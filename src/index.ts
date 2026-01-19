import Resolver from '@forge/resolver';
import api, { route, Response as ForgeResponse, storage } from '@forge/api';
import { Node, Edge, Epic, EpicGroup, GraphResponse } from './types';

const resolver = new Resolver();

// ============================================================================
// Type Definitions (declared early for cache typing)
// ============================================================================

// Available field for "More Filters" feature
interface AvailableField {
  id: string;        // e.g., "labels", "customfield_10001"
  name: string;      // Human-readable name
  type: 'text' | 'select' | 'multi-select' | 'user' | 'date' | 'number';
  searchable: boolean;
}

// User-saved configuration
interface SavedConfig {
  selectedProjects: string[];
  selectedSprints: number[];
  selectedEpicStatuses: string[];
  selectedStoryStatuses: string[];
  selectedBugStatuses: string[];
  additionalFilters: Array<{ fieldId: string; fieldName: string; operator: string; value: string }>;
  savedAt: string;
}

interface JiraProject {
  id: string;
  key: string;
  name: string;
}

interface JiraBoard {
  id: number;
  name: string;
  type: string;
}

interface JiraSprint {
  id: number;
  name: string;
  state: string;
  startDate?: string;
  endDate?: string;
  completeDate?: string;
}

// ============================================================================
// In-memory cache (per Lambda invocation)
// ============================================================================
const cache: {
  projects?: { data: JiraProject[]; timestamp: number };
  boards: Map<string, { data: JiraBoard[]; timestamp: number }>;
  sprints: Map<number, { data: JiraSprint[]; timestamp: number }>;
} = {
  projects: undefined,
  boards: new Map(),
  sprints: new Map()
};

const CACHE_TTL_MS = 60000; // 1 minute cache TTL

function isCacheValid(timestamp: number): boolean {
  return Date.now() - timestamp < CACHE_TTL_MS;
}

// ============================================================================
// Helper: Handle Jira API response with error handling
// ============================================================================
async function handleJiraResponse<T>(response: ForgeResponse): Promise<T> {
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Jira API error (${response.status}): ${errorText}`);
  }
  return response.json() as Promise<T>;
}

// ============================================================================
// 1. getProjects - List all accessible projects (pagination-safe, cached)
// ============================================================================
interface ProjectSearchResponse {
  values: Array<{
    id: string;
    key: string;
    name: string;
  }>;
  startAt: number;
  maxResults: number;
  total: number;
  isLast: boolean;
}

async function fetchAllProjects(): Promise<JiraProject[]> {
  const allProjects: JiraProject[] = [];
  let startAt = 0;
  const maxResults = 50;
  let hasMore = true;

  while (hasMore) {
    // Use URLSearchParams for query parameters as per Forge documentation
    const queryParams = new URLSearchParams({
      startAt: String(startAt),
      maxResults: String(maxResults)
    });
    
    const response = await api.asUser().requestJira(
      route`/rest/api/3/project/search?${queryParams}`,
      { headers: { 'Accept': 'application/json' } }
    );
    const data = await handleJiraResponse<ProjectSearchResponse>(response);

    for (const p of data.values) {
      allProjects.push({
        id: p.id,
        key: p.key,
        name: p.name
      });
    }

    startAt += data.values.length;
    hasMore = !data.isLast && data.values.length > 0;
  }

  return allProjects;
}

resolver.define('getProjects', async (): Promise<{ success: boolean; data?: JiraProject[]; error?: string }> => {
  try {
    // Check cache first
    if (cache.projects && isCacheValid(cache.projects.timestamp)) {
      console.log('getProjects: returning cached data');
      return { success: true, data: cache.projects.data };
    }

    // Fetch with pagination
    const projects = await fetchAllProjects();

    // Store in cache
    cache.projects = { data: projects, timestamp: Date.now() };

    return { success: true, data: projects };
  } catch (error) {
    console.error('getProjects error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching projects' };
  }
});

// ============================================================================
// 1b. getFixVersions - Get all fix versions across projects
// ============================================================================
interface JiraVersion {
  id: string;
  name: string;
  description?: string;
  archived: boolean;
  released: boolean;
  releaseDate?: string;
  projectId: number;
}

interface VersionResponse {
  values: JiraVersion[];
  startAt: number;
  maxResults: number;
  total: number;
  isLast: boolean;
}

interface FixVersionOption {
  id: string;
  name: string;
  projectId: number;
  projectKey: string;
  released: boolean;
  releaseDate?: string;
}

async function fetchVersionsForProject(projectKey: string): Promise<FixVersionOption[]> {
  const versions: FixVersionOption[] = [];
  let startAt = 0;
  const maxResults = 50;
  let hasMore = true;

  while (hasMore) {
    const queryParams = new URLSearchParams({
      startAt: String(startAt),
      maxResults: String(maxResults)
    });
    
    const response = await api.asUser().requestJira(
      route`/rest/api/3/project/${projectKey}/version?${queryParams}`,
      { headers: { 'Accept': 'application/json' } }
    );
    const data = await handleJiraResponse<VersionResponse>(response);

    for (const v of data.values) {
      // Only include non-archived versions
      if (!v.archived) {
        versions.push({
          id: v.id,
          name: v.name,
          projectId: v.projectId,
          projectKey: projectKey,
          released: v.released,
          releaseDate: v.releaseDate
        });
      }
    }

    startAt += data.values.length;
    hasMore = !data.isLast && data.values.length > 0;
  }

  return versions;
}

resolver.define('getFixVersions', async (): Promise<{ success: boolean; data?: FixVersionOption[]; error?: string }> => {
  try {
    // First get all projects
    let projects: JiraProject[];
    if (cache.projects && isCacheValid(cache.projects.timestamp)) {
      projects = cache.projects.data;
    } else {
      projects = await fetchAllProjects();
      cache.projects = { data: projects, timestamp: Date.now() };
    }

    // Fetch versions for all projects in parallel
    const versionPromises = projects.map(p => 
      fetchVersionsForProject(p.key).catch(err => {
        console.warn(`Failed to fetch versions for ${p.key}:`, err);
        return [] as FixVersionOption[];
      })
    );
    
    const versionArrays = await Promise.all(versionPromises);
    const allVersions = versionArrays.flat();

    // Deduplicate by id (in case same version appears somehow)
    const uniqueVersions = Array.from(
      new Map(allVersions.map(v => [v.id, v])).values()
    );

    // Sort by name
    uniqueVersions.sort((a, b) => a.name.localeCompare(b.name));

    return { success: true, data: uniqueVersions };
  } catch (error) {
    console.error('getFixVersions error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching fix versions' };
  }
});

// ============================================================================
// 1c. getStatusesForProjects - Get workflow statuses by issue type for projects
// ============================================================================
interface ProjectStatusesResponse {
  self: string;
  id: string;
  name: string;
  subtask: boolean;
  statuses: Array<{
    self: string;
    id: string;
    name: string;
    statusCategory: {
      self: string;
      id: number;
      key: string;
      colorName: string;
      name: string;
    };
  }>;
}

interface StatusesByTypeAndStatus {
  types: string[];
  statuses: string[];
}

resolver.define('getStatusesForProjects', async (req): Promise<{ success: boolean; data?: StatusesByTypeAndStatus; error?: string }> => {
  try {
    const { projectKeys } = req.payload as { projectKeys: string[] };

    if (!projectKeys || projectKeys.length === 0) {
      return { success: false, error: 'projectKeys array is required' };
    }

    console.log(`getStatusesForProjects: fetching statuses for ${projectKeys.length} projects`);

    // Fetch statuses for all projects in parallel
    const statusPromises = projectKeys.map(async (projectKey) => {
      try {
        const response = await api.asUser().requestJira(
          route`/rest/api/3/project/${projectKey}/statuses`,
          { headers: { 'Accept': 'application/json' } }
        );
        
        if (!response.ok) {
          console.warn(`Failed to fetch statuses for ${projectKey}: ${response.status}`);
          return null;
        }
        
        const data = await response.json() as ProjectStatusesResponse[];
        return data;
      } catch (err) {
        console.warn(`Error fetching statuses for ${projectKey}:`, err);
        return null;
      }
    });

    const allProjectStatuses = await Promise.all(statusPromises);

    // Aggregate types and statuses
    const typeSet = new Set<string>();
    const statusSet = new Set<string>();

    for (const projectStatuses of allProjectStatuses) {
      if (!projectStatuses) continue;
      
      for (const issueType of projectStatuses) {
        const typeName = issueType.name.toLowerCase();
        
        // Add types: Epic, Story, Bug
        if (typeName === 'epic') {
          typeSet.add('Epic');
        } else if (typeName === 'story' || typeName === 'task') {
          typeSet.add('Story');
        } else if (typeName === 'bug') {
          typeSet.add('Bug');
        }
        
        // Add all statuses for this issue type
        const statuses = issueType.statuses.map(s => s.name);
        statuses.forEach(s => statusSet.add(s));
      }
    }

    // Convert to sorted arrays
    const result: StatusesByTypeAndStatus = {
      types: Array.from(typeSet).sort(),
      statuses: Array.from(statusSet).sort()
    };

    console.log(`getStatusesForProjects: found ${result.types.length} types, ${result.statuses.length} statuses`);

    return { success: true, data: result };
  } catch (error) {
    console.error('getStatusesForProjects error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching statuses' };
  }
});

// ============================================================================
// 2. getBoardsForProject - List scrum/kanban boards for a project (cached)
// ============================================================================
interface BoardsResponse {
  values: JiraBoard[];
  isLast: boolean;
  maxResults: number;
  startAt: number;
}

interface BoardsResult {
  boards: JiraBoard[];
  hint?: string;
}

async function fetchBoardsForProject(projectKey: string): Promise<BoardsResult> {
  const allBoards: JiraBoard[] = [];
  let startAt = 0;
  const maxResults = 50;
  let hasMore = true;

  while (hasMore) {
    const queryParams = new URLSearchParams({
      projectKeyOrId: projectKey,
      startAt: String(startAt),
      maxResults: String(maxResults)
    });
    
    const response = await api.asUser().requestJira(
      route`/rest/agile/1.0/board?${queryParams}`,
      { headers: { 'Accept': 'application/json' } }
    );
    const data = await handleJiraResponse<BoardsResponse>(response);

    // Filter to scrum and kanban boards only
    const validBoards = data.values.filter(b => b.type === 'scrum' || b.type === 'kanban');
    
    for (const b of validBoards) {
      allBoards.push({
        id: b.id,
        name: b.name,
        type: b.type
      });
    }

    startAt += data.values.length;
    hasMore = !data.isLast && data.values.length > 0;
  }

  // Generate hint if multiple boards exist
  let hint: string | undefined;
  if (allBoards.length > 1) {
    const scrumCount = allBoards.filter(b => b.type === 'scrum').length;
    const kanbanCount = allBoards.filter(b => b.type === 'kanban').length;
    const parts: string[] = [];
    if (scrumCount > 0) parts.push(`${scrumCount} Scrum`);
    if (kanbanCount > 0) parts.push(`${kanbanCount} Kanban`);
    hint = `This project has ${allBoards.length} boards (${parts.join(', ')}). Select the one containing your sprints.`;
  }

  return { boards: allBoards, hint };
}

resolver.define('getBoardsForProject', async (req): Promise<{ success: boolean; data?: JiraBoard[]; hint?: string; error?: string }> => {
  try {
    const { projectKey } = req.payload as { projectKey: string };

    if (!projectKey) {
      return { success: false, error: 'projectKey is required' };
    }

    // Check cache first
    const cached = cache.boards.get(projectKey);
    if (cached && isCacheValid(cached.timestamp)) {
      console.log(`getBoardsForProject: returning cached data for ${projectKey}`);
      const hint = cached.data.length > 1 
        ? `This project has ${cached.data.length} boards. Select the one containing your sprints.`
        : undefined;
      return { success: true, data: cached.data, hint };
    }

    // Fetch with pagination
    const result = await fetchBoardsForProject(projectKey);

    // Store in cache
    cache.boards.set(projectKey, { data: result.boards, timestamp: Date.now() });

    return { success: true, data: result.boards, hint: result.hint };
  } catch (error) {
    console.error('getBoardsForProject error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching boards' };
  }
});

// ============================================================================
// 3. getSprints - List sprints for a board (all states, paginated, sorted)
// ============================================================================
interface SprintsResponse {
  values: Array<{
    id: number;
    name: string;
    state: string;
    startDate?: string;
    endDate?: string;
    completeDate?: string;
    originBoardId?: number;
    goal?: string;
  }>;
  isLast: boolean;
  maxResults: number;
  startAt: number;
}

// State priority for sorting (active first, then future, then closed)
const STATE_PRIORITY: Record<string, number> = {
  'active': 0,
  'future': 1,
  'closed': 2
};

function normalizeToISO(dateStr?: string): string | undefined {
  if (!dateStr) return undefined;
  try {
    const date = new Date(dateStr);
    return isNaN(date.getTime()) ? dateStr : date.toISOString();
  } catch {
    return dateStr;
  }
}

async function fetchAllSprints(boardId: number): Promise<JiraSprint[]> {
  const allSprints: JiraSprint[] = [];
  let startAt = 0;
  const maxResults = 50;
  let hasMore = true;

  while (hasMore) {
    const queryParams = new URLSearchParams({
      startAt: String(startAt),
      maxResults: String(maxResults),
      state: 'active,future,closed'
    });
    
    // Fetch all sprint states - boardId as path param, rest as query params
    const response = await api.asUser().requestJira(
      route`/rest/agile/1.0/board/${boardId}/sprint?${queryParams}`,
      { headers: { 'Accept': 'application/json' } }
    );
    const data = await handleJiraResponse<SprintsResponse>(response);

    for (const s of data.values) {
      allSprints.push({
        id: s.id,
        name: s.name,
        state: s.state,
        startDate: normalizeToISO(s.startDate),
        endDate: normalizeToISO(s.endDate),
        completeDate: normalizeToISO(s.completeDate)
      });
    }

    startAt += data.values.length;
    hasMore = !data.isLast && data.values.length > 0;
  }

  // Sort: active first, then future, then closed; within each group by startDate descending
  allSprints.sort((a, b) => {
    const stateA = STATE_PRIORITY[a.state] ?? 3;
    const stateB = STATE_PRIORITY[b.state] ?? 3;
    
    if (stateA !== stateB) {
      return stateA - stateB;
    }
    
    // Within same state, sort by startDate descending (newest first)
    const dateA = a.startDate ? new Date(a.startDate).getTime() : 0;
    const dateB = b.startDate ? new Date(b.startDate).getTime() : 0;
    return dateB - dateA;
  });

  return allSprints;
}

resolver.define('getSprints', async (req): Promise<{ success: boolean; data?: JiraSprint[]; error?: string }> => {
  try {
    const { boardId } = req.payload as { boardId: number };

    if (!boardId) {
      return { success: false, error: 'boardId is required' };
    }

    // Check cache first
    const cached = cache.sprints.get(boardId);
    if (cached && isCacheValid(cached.timestamp)) {
      console.log(`getSprints: returning cached data for board ${boardId}`);
      return { success: true, data: cached.data };
    }

    // Fetch all sprints with pagination
    const sprints = await fetchAllSprints(boardId);

    // Store in cache
    cache.sprints.set(boardId, { data: sprints, timestamp: Date.now() });

    return { success: true, data: sprints };
  } catch (error) {
    console.error('getSprints error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching sprints' };
  }
});

// ============================================================================
// 3b. getSprintsForProject - Get all sprints for a project across all boards
// ============================================================================

interface ProjectSprintOption {
  sprintId: number;
  sprintName: string;
  label: string;  // Display label (may include board name if duplicate sprint names)
  state: string;
  startDate?: string;
  endDate?: string;
  boardId: number;
  boardName: string;
}

/**
 * Fetches all sprints for a project by:
 * 1. Finding all boards for the project
 * 2. Fetching sprints from each board (active + future + last 10 closed)
 * 3. Deduplicating by sprintId
 * 4. Adding boardName to label if sprint names collide
 */
resolver.define('getSprintsForProject', async (req): Promise<{ success: boolean; data?: ProjectSprintOption[]; error?: string }> => {
  try {
    const { projectKey } = req.payload as { projectKey: string };

    if (!projectKey) {
      return { success: false, error: 'projectKey is required' };
    }

    console.log(`getSprintsForProject: fetching sprints for project ${projectKey}`);
    const startTime = Date.now();

    // Step 1: Get all boards for this project
    let boards: JiraBoard[];
    const cachedBoards = cache.boards.get(projectKey);
    if (cachedBoards && isCacheValid(cachedBoards.timestamp)) {
      boards = cachedBoards.data;
    } else {
      const boardResult = await fetchBoardsForProject(projectKey);
      boards = boardResult.boards;
      cache.boards.set(projectKey, { data: boards, timestamp: Date.now() });
    }

    if (boards.length === 0) {
      return { success: true, data: [] };
    }

    // Step 2: Fetch sprints from all boards in parallel
    const sprintPromises = boards.map(async (board) => {
      try {
        // Check cache first
        const cachedSprints = cache.sprints.get(board.id);
        if (cachedSprints && isCacheValid(cachedSprints.timestamp)) {
          return { board, sprints: cachedSprints.data };
        }

        const sprints = await fetchAllSprints(board.id);
        cache.sprints.set(board.id, { data: sprints, timestamp: Date.now() });
        return { board, sprints };
      } catch (err) {
        console.warn(`Failed to fetch sprints for board ${board.id}: ${err}`);
        return { board, sprints: [] };
      }
    });

    const boardSprintResults = await Promise.all(sprintPromises);

    // Step 3: Merge and deduplicate by sprintId
    const sprintMap = new Map<number, ProjectSprintOption>();
    const sprintNameCounts = new Map<string, number>();

    // First pass: collect all sprints and count name occurrences
    for (const { board, sprints } of boardSprintResults) {
      // Filter: active + future + last 10 closed
      const activeFuture = sprints.filter(s => s.state === 'active' || s.state === 'future');
      const closed = sprints.filter(s => s.state === 'closed').slice(0, 10);
      const filteredSprints = [...activeFuture, ...closed];

      for (const sprint of filteredSprints) {
        if (!sprintMap.has(sprint.id)) {
          sprintMap.set(sprint.id, {
            sprintId: sprint.id,
            sprintName: sprint.name,
            label: sprint.name,  // Will be updated if duplicates exist
            state: sprint.state,
            startDate: sprint.startDate,
            endDate: sprint.endDate,
            boardId: board.id,
            boardName: board.name
          });
          
          // Count sprint names
          sprintNameCounts.set(sprint.name, (sprintNameCounts.get(sprint.name) || 0) + 1);
        }
      }
    }

    // Step 4: Update labels for duplicate sprint names
    const sprintOptions = Array.from(sprintMap.values());
    for (const option of sprintOptions) {
      if ((sprintNameCounts.get(option.sprintName) || 0) > 1) {
        option.label = `${option.sprintName} (${option.boardName})`;
      }
    }

    // Sort: active first, then future, then closed; within each group by startDate descending
    sprintOptions.sort((a, b) => {
      const stateA = STATE_PRIORITY[a.state] ?? 3;
      const stateB = STATE_PRIORITY[b.state] ?? 3;
      
      if (stateA !== stateB) {
        return stateA - stateB;
      }
      
      // Within same state, sort by startDate descending (newest first)
      const dateA = a.startDate ? new Date(a.startDate).getTime() : 0;
      const dateB = b.startDate ? new Date(b.startDate).getTime() : 0;
      return dateB - dateA;
    });

    const elapsed = Date.now() - startTime;
    console.log(`getSprintsForProject: found ${sprintOptions.length} sprints across ${boards.length} boards in ${elapsed}ms`);

    return { success: true, data: sprintOptions };
  } catch (error) {
    console.error('getSprintsForProject error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching sprints for project' };
  }
});

// ============================================================================
// 3c. getSprintsForProjects - Get sprints for MULTIPLE projects at once
// ============================================================================

interface MultiProjectSprintOption {
  sprintId: number;
  sprintName: string;
  label: string;  // Display label (may include board name if duplicate sprint names)
  state: string;
  startDate?: string;
  endDate?: string;
  boardName?: string;
  projectKeysMatched: string[];  // Which of the selected projects this sprint belongs to
}

/**
 * Fetches all sprints for multiple projects by:
 * 1. Finding all boards for each project
 * 2. Fetching sprints from each board (active + future + last 10 closed)
 * 3. Merging and deduplicating by sprintId
 * 4. Tracking which projects each sprint belongs to
 */
resolver.define('getSprintsForProjects', async (req): Promise<{ success: boolean; data?: MultiProjectSprintOption[]; error?: string }> => {
  try {
    const { projectKeys } = req.payload as { projectKeys: string[] };

    if (!projectKeys || projectKeys.length === 0) {
      return { success: false, error: 'projectKeys array is required' };
    }

    console.log(`getSprintsForProjects: fetching sprints for ${projectKeys.length} projects: ${projectKeys.join(', ')}`);
    const startTime = Date.now();

    // Step 1: Get all boards for all projects in parallel
    const boardPromises = projectKeys.map(async (projectKey) => {
      let boards: JiraBoard[];
      const cachedBoards = cache.boards.get(projectKey);
      if (cachedBoards && isCacheValid(cachedBoards.timestamp)) {
        boards = cachedBoards.data;
      } else {
        const boardResult = await fetchBoardsForProject(projectKey);
        boards = boardResult.boards;
        cache.boards.set(projectKey, { data: boards, timestamp: Date.now() });
      }
      return { projectKey, boards };
    });

    const projectBoardResults = await Promise.all(boardPromises);

    // Collect unique boards (board can appear for multiple projects)
    const boardToProjects = new Map<number, { board: JiraBoard; projectKeys: Set<string> }>();
    for (const { projectKey, boards } of projectBoardResults) {
      for (const board of boards) {
        if (!boardToProjects.has(board.id)) {
          boardToProjects.set(board.id, { board, projectKeys: new Set() });
        }
        boardToProjects.get(board.id)!.projectKeys.add(projectKey);
      }
    }

    const uniqueBoards = Array.from(boardToProjects.values());
    
    if (uniqueBoards.length === 0) {
      return { success: true, data: [] };
    }

    // Step 2: Fetch sprints from all unique boards in parallel
    const sprintPromises = uniqueBoards.map(async ({ board, projectKeys: boardProjectKeys }) => {
      try {
        const cachedSprints = cache.sprints.get(board.id);
        if (cachedSprints && isCacheValid(cachedSprints.timestamp)) {
          return { board, sprints: cachedSprints.data, projectKeys: boardProjectKeys };
        }

        const sprints = await fetchAllSprints(board.id);
        cache.sprints.set(board.id, { data: sprints, timestamp: Date.now() });
        return { board, sprints, projectKeys: boardProjectKeys };
      } catch (err) {
        console.warn(`Failed to fetch sprints for board ${board.id}: ${err}`);
        return { board, sprints: [], projectKeys: boardProjectKeys };
      }
    });

    const boardSprintResults = await Promise.all(sprintPromises);

    // Step 3: Merge and deduplicate by sprintId, tracking project keys
    const sprintMap = new Map<number, MultiProjectSprintOption>();
    const sprintNameCounts = new Map<string, number>();

    for (const { board, sprints, projectKeys: boardProjectKeys } of boardSprintResults) {
      // Filter: active + future + last 10 closed
      const activeFuture = sprints.filter(s => s.state === 'active' || s.state === 'future');
      const closed = sprints.filter(s => s.state === 'closed').slice(0, 10);
      const filteredSprints = [...activeFuture, ...closed];

      for (const sprint of filteredSprints) {
        if (!sprintMap.has(sprint.id)) {
          sprintMap.set(sprint.id, {
            sprintId: sprint.id,
            sprintName: sprint.name,
            label: sprint.name,
            state: sprint.state,
            startDate: sprint.startDate,
            endDate: sprint.endDate,
            boardName: board.name,
            projectKeysMatched: Array.from(boardProjectKeys)
          });
          
          sprintNameCounts.set(sprint.name, (sprintNameCounts.get(sprint.name) || 0) + 1);
        } else {
          // Merge project keys for existing sprint
          const existing = sprintMap.get(sprint.id)!;
          for (const pk of Array.from(boardProjectKeys)) {
            if (!existing.projectKeysMatched.includes(pk)) {
              existing.projectKeysMatched.push(pk);
            }
          }
        }
      }
    }

    // Step 4: Update labels for duplicate sprint names
    const sprintOptions = Array.from(sprintMap.values());
    for (const option of sprintOptions) {
      if ((sprintNameCounts.get(option.sprintName) || 0) > 1) {
        option.label = `${option.sprintName} (${option.boardName})`;
      }
    }

    // Sort: active first, then future, then closed; within each group by startDate descending
    sprintOptions.sort((a, b) => {
      const stateA = STATE_PRIORITY[a.state] ?? 3;
      const stateB = STATE_PRIORITY[b.state] ?? 3;
      
      if (stateA !== stateB) {
        return stateA - stateB;
      }
      
      const dateA = a.startDate ? new Date(a.startDate).getTime() : 0;
      const dateB = b.startDate ? new Date(b.startDate).getTime() : 0;
      return dateB - dateA;
    });

    const elapsed = Date.now() - startTime;
    console.log(`getSprintsForProjects: found ${sprintOptions.length} sprints across ${uniqueBoards.length} boards in ${elapsed}ms`);

    return { success: true, data: sprintOptions };
  } catch (error) {
    console.error('getSprintsForProjects error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching sprints for projects' };
  }
});

// ============================================================================
// 3d. getSprintsForFixVersions - Get sprints based on issues in fix versions
// ============================================================================
/**
 * Fetches sprints that contain issues associated with the specified fix versions.
 * This uses JQL to find issues with those fix versions, then extracts their sprint IDs.
 */
resolver.define('getSprintsForFixVersions', async (req): Promise<{ success: boolean; data?: MultiProjectSprintOption[]; error?: string }> => {
  try {
    const { fixVersionIds } = req.payload as { fixVersionIds: string[] };

    if (!fixVersionIds || fixVersionIds.length === 0) {
      return { success: false, error: 'fixVersionIds array is required' };
    }

    console.log(`getSprintsForFixVersions: fetching sprints for ${fixVersionIds.length} fix versions`);
    const startTime = Date.now();

    // Step 1: Query issues with these fix versions to get their project keys
    const jql = `fixVersion in (${fixVersionIds.join(',')})`;
    
    const response = await api.asUser().requestJira(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          jql,
          fields: ['project', 'sprint'],
          maxResults: 100
        })
      }
    );

    interface SearchResponse {
      issues: Array<{
        fields: {
          project: { key: string };
          sprint?: { id: number; name: string; state: string } | Array<{ id: number; name: string; state: string }> | null;
        };
      }>;
      total: number;
    }

    const data = await handleJiraResponse<SearchResponse>(response);
    
    // Extract unique project keys from the issues
    const projectKeysSet = new Set<string>();
    for (const issue of data.issues) {
      projectKeysSet.add(issue.fields.project.key);
    }
    const projectKeys = Array.from(projectKeysSet);

    if (projectKeys.length === 0) {
      return { success: true, data: [] };
    }

    // Step 2: Now use the same logic as getSprintsForProjects to get sprints for these projects
    // Get all boards for all projects in parallel
    const boardPromises = projectKeys.map(async (projectKey) => {
      let boards: JiraBoard[];
      const cachedBoards = cache.boards.get(projectKey);
      if (cachedBoards && isCacheValid(cachedBoards.timestamp)) {
        boards = cachedBoards.data;
      } else {
        const boardResult = await fetchBoardsForProject(projectKey);
        boards = boardResult.boards;
        cache.boards.set(projectKey, { data: boards, timestamp: Date.now() });
      }
      return { projectKey, boards };
    });

    const projectBoardResults = await Promise.all(boardPromises);

    // Collect unique boards
    const boardToProjects = new Map<number, { board: JiraBoard; projectKeys: Set<string> }>();
    for (const { projectKey, boards } of projectBoardResults) {
      for (const board of boards) {
        if (!boardToProjects.has(board.id)) {
          boardToProjects.set(board.id, { board, projectKeys: new Set() });
        }
        boardToProjects.get(board.id)!.projectKeys.add(projectKey);
      }
    }

    const uniqueBoards = Array.from(boardToProjects.values());
    
    if (uniqueBoards.length === 0) {
      return { success: true, data: [] };
    }

    // Step 3: Fetch sprints from all unique boards in parallel
    const sprintPromises = uniqueBoards.map(async ({ board, projectKeys: boardProjectKeys }) => {
      try {
        const cachedSprints = cache.sprints.get(board.id);
        if (cachedSprints && isCacheValid(cachedSprints.timestamp)) {
          return { board, sprints: cachedSprints.data, projectKeys: boardProjectKeys };
        }

        const sprints = await fetchAllSprints(board.id);
        cache.sprints.set(board.id, { data: sprints, timestamp: Date.now() });
        return { board, sprints, projectKeys: boardProjectKeys };
      } catch (err) {
        console.warn(`Failed to fetch sprints for board ${board.id}: ${err}`);
        return { board, sprints: [], projectKeys: boardProjectKeys };
      }
    });

    const boardSprintResults = await Promise.all(sprintPromises);

    // Step 4: Merge and deduplicate by sprintId
    const sprintMap = new Map<number, MultiProjectSprintOption>();
    const sprintNameCounts = new Map<string, number>();

    for (const { board, sprints, projectKeys: boardProjectKeys } of boardSprintResults) {
      const activeFuture = sprints.filter(s => s.state === 'active' || s.state === 'future');
      const closed = sprints.filter(s => s.state === 'closed').slice(0, 10);
      const filteredSprints = [...activeFuture, ...closed];

      for (const sprint of filteredSprints) {
        if (!sprintMap.has(sprint.id)) {
          sprintMap.set(sprint.id, {
            sprintId: sprint.id,
            sprintName: sprint.name,
            label: sprint.name,
            state: sprint.state,
            startDate: sprint.startDate,
            endDate: sprint.endDate,
            boardName: board.name,
            projectKeysMatched: Array.from(boardProjectKeys)
          });
          
          sprintNameCounts.set(sprint.name, (sprintNameCounts.get(sprint.name) || 0) + 1);
        } else {
          const existing = sprintMap.get(sprint.id)!;
          for (const pk of Array.from(boardProjectKeys)) {
            if (!existing.projectKeysMatched.includes(pk)) {
              existing.projectKeysMatched.push(pk);
            }
          }
        }
      }
    }

    // Update labels for duplicate sprint names
    const sprintOptions = Array.from(sprintMap.values());
    for (const option of sprintOptions) {
      if ((sprintNameCounts.get(option.sprintName) || 0) > 1) {
        option.label = `${option.sprintName} (${option.boardName})`;
      }
    }

    // Sort: active first, then future, then closed
    sprintOptions.sort((a, b) => {
      const stateA = STATE_PRIORITY[a.state] ?? 3;
      const stateB = STATE_PRIORITY[b.state] ?? 3;
      
      if (stateA !== stateB) {
        return stateA - stateB;
      }
      
      const dateA = a.startDate ? new Date(a.startDate).getTime() : 0;
      const dateB = b.startDate ? new Date(b.startDate).getTime() : 0;
      return dateB - dateA;
    });

    const elapsed = Date.now() - startTime;
    console.log(`getSprintsForFixVersions: found ${sprintOptions.length} sprints from ${projectKeys.length} projects in ${elapsed}ms`);

    return { success: true, data: sprintOptions };
  } catch (error) {
    console.error('getSprintsForFixVersions error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error fetching sprints for fix versions' };
  }
});

// ============================================================================
// 4. getSprintGraph - Build dependency graph for selected sprints
// ============================================================================

// Extended issue interface with sprint field
interface JiraIssueWithSprint {
  id: string;
  key: string;
  fields: {
    summary: string;
    issuetype: { name: string };
    status: { name: string; statusCategory: { key: string } };
    assignee?: { displayName: string; accountId: string };
    duedate?: string;
    project: { key: string };
    sprint?: { id: number; name: string; state: string } | null;
    parent?: { key: string; fields?: { summary?: string; issuetype?: { name: string } } };  // Epic parent
    issuelinks?: Array<{
      id: string;
      type: { name: string; inward: string; outward: string };
      inwardIssue?: { key: string; fields?: { status?: { name: string; statusCategory?: { key: string } }; summary?: string; issuetype?: { name: string } } };
      outwardIssue?: { key: string; fields?: { status?: { name: string; statusCategory?: { key: string } }; summary?: string; issuetype?: { name: string } } };
    }>;
    // Additional fields for hover tooltip
    priority?: { name: string };
    labels?: string[];
    components?: Array<{ name: string }>;
    reporter?: { displayName: string };
    description?: any;  // ADF format or string
    customfield_10016?: number;  // Story Points (common field ID)
  };
}

// Response from Agile sprint issues endpoint
interface SprintIssuesResponse {
  issues: JiraIssueWithSprint[];
  total: number;
  startAt: number;
  maxResults: number;
}

// Response from JQL search (for external issues)
interface SearchResponse {
  issues: JiraIssueWithSprint[];
  total: number;
  startAt: number;
  maxResults: number;
}

// Use *navigable to get all user-visible fields including custom fields
const GRAPH_FIELDS = '*navigable';

// Issue cache to avoid re-fetching same issues across multiple sprints
const issueCache = new Map<string, { issue: JiraIssueWithSprint; timestamp: number }>();
const ISSUE_CACHE_TTL_MS = 30000; // 30 seconds for issue cache

function getIssueFromCache(key: string): JiraIssueWithSprint | null {
  const cached = issueCache.get(key);
  if (cached && Date.now() - cached.timestamp < ISSUE_CACHE_TTL_MS) {
    return cached.issue;
  }
  return null;
}

function cacheIssue(issue: JiraIssueWithSprint): void {
  issueCache.set(issue.key, { issue, timestamp: Date.now() });
}

/**
 * Fetch all issues for a list of projects using JQL
 * This is used when no sprints are selected - fetches by project directly
 */
async function fetchProjectIssues(projectKeys: string[]): Promise<JiraIssueWithSprint[]> {
  if (projectKeys.length === 0) return [];
  
  const allIssues: JiraIssueWithSprint[] = [];
  
  // Build JQL: project in (KEY1, KEY2, ...) AND issueType in (Epic, Story, Bug, Task, Sub-task)
  const projectsJql = projectKeys.map(k => `"${k}"`).join(', ');
  const jql = `project in (${projectsJql}) AND issueType in (Epic, Story, Bug, Task, Sub-task, Subtask) ORDER BY created DESC`;
  
  console.log(`fetchProjectIssues: Fetching issues with JQL: ${jql}`);
  
  let nextPageToken: string | undefined = undefined;
  const maxResults = 100;
  let hasMore = true;
  let totalFetched = 0;

  while (hasMore) {
    const requestBody: any = {
      jql: jql,
      maxResults: maxResults,
      fields: GRAPH_FIELDS.split(',')
    };
    if (nextPageToken) {
      requestBody.nextPageToken = nextPageToken;
    }
    
    const response = await api.asUser().requestJira(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: { 
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      }
    );
    const data = await handleJiraResponse<{ issues: JiraIssueWithSprint[]; nextPageToken?: string }>(response);

    // Cache each issue
    for (const issue of data.issues) {
      cacheIssue(issue);
    }

    allIssues.push(...data.issues);
    totalFetched += data.issues.length;
    
    // Check for more pages
    if (data.nextPageToken) {
      nextPageToken = data.nextPageToken;
    } else {
      hasMore = false;
    }
    
    // Safety limit to avoid infinite loops
    if (totalFetched > 5000) {
      console.warn('fetchProjectIssues: Hit safety limit of 5000 issues');
      hasMore = false;
    }
  }

  console.log(`fetchProjectIssues: Fetched ${allIssues.length} issues from ${projectKeys.length} projects`);
  return allIssues;
}

/**
 * Fetch all issues for a single sprint using Agile endpoint
 * Caches fetched issues to avoid re-fetching across multiple sprints
 */
async function fetchSprintIssues(sprintId: number): Promise<JiraIssueWithSprint[]> {
  const allIssues: JiraIssueWithSprint[] = [];
  let startAt = 0;
  const maxResults = 100;
  let hasMore = true;

  while (hasMore) {
    const queryParams = new URLSearchParams({
      startAt: String(startAt),
      maxResults: String(maxResults),
      fields: GRAPH_FIELDS
    });
    
    const response = await api.asUser().requestJira(
      route`/rest/agile/1.0/sprint/${sprintId}/issue?${queryParams}`,
      { headers: { 'Accept': 'application/json' } }
    );
    const data = await handleJiraResponse<SprintIssuesResponse>(response);

    // Cache each issue
    for (const issue of data.issues) {
      cacheIssue(issue);
    }

    allIssues.push(...data.issues);
    startAt += data.issues.length;
    hasMore = startAt < data.total;
  }

  return allIssues;
}

/**
 * Batch fetch external issues by keys using JQL
 * First checks cache, only fetches uncached issues
 */
async function fetchExternalIssues(keys: string[]): Promise<JiraIssueWithSprint[]> {
  if (keys.length === 0) return [];

  const allIssues: JiraIssueWithSprint[] = [];
  const keysToFetch: string[] = [];
  
  // Check cache first
  for (const key of keys) {
    const cached = getIssueFromCache(key);
    if (cached) {
      allIssues.push(cached);
    } else {
      keysToFetch.push(key);
    }
  }
  
  if (keysToFetch.length === 0) {
    return allIssues;
  }

  console.log(`Cache hit: ${keys.length - keysToFetch.length}/${keys.length}, fetching ${keysToFetch.length} issues`);
  
  // Batch keys in groups of 50 to avoid URL length limits
  const batchSize = 50;
  for (let i = 0; i < keysToFetch.length; i += batchSize) {
    const batchKeys = keysToFetch.slice(i, i + batchSize);
    const jql = `key in (${batchKeys.join(',')})`;
    
    let nextPageToken: string | undefined = undefined;
    const maxResults = 100;
    let hasMore = true;

    while (hasMore) {
      // Use the new /rest/api/3/search/jql POST endpoint (old /search is deprecated)
      const requestBody: any = {
        jql: jql,
        maxResults: maxResults,
        fields: GRAPH_FIELDS.split(',')
      };
      if (nextPageToken) {
        requestBody.nextPageToken = nextPageToken;
      }
      
      const response = await api.asUser().requestJira(
        route`/rest/api/3/search/jql`,
        { 
          method: 'POST',
          headers: { 
            'Accept': 'application/json',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(requestBody)
        }
      );
      const data = await handleJiraResponse<any>(response);

      allIssues.push(...data.issues);
      nextPageToken = data.nextPageToken;
      hasMore = !data.isLast && !!nextPageToken;
    }
  }

  return allIssues;
}

/**
 * Check if a link type represents a blocking relationship (case-insensitive)
 * For MVP, we only care about "Blocks" type links
 */
function isBlockingLink(linkTypeName: string, inwardDesc: string, outwardDesc: string): boolean {
  const lowerName = linkTypeName.toLowerCase();
  const lowerInward = inwardDesc.toLowerCase();
  const lowerOutward = outwardDesc.toLowerCase();
  
  // Check for blocking relationships (case-insensitive)
  return (
    lowerName.includes('block') ||
    lowerInward.includes('blocked') ||
    lowerInward.includes('is blocked') ||
    lowerOutward.includes('blocks')
  );
}

/**
 * Extract displayable value from a Jira field
 */
function extractFieldValue(value: any): string | number | string[] | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  
  // Array of objects (like components, versions, etc.)
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    // Check if array contains objects with name/displayName/value
    if (typeof value[0] === 'object') {
      const names = value.map((item: any) => 
        item.displayName || item.name || item.value || String(item)
      ).filter(Boolean);
      return names.length > 0 ? names : undefined;
    }
    // Array of primitives
    return value;
  }
  
  // Object with displayName, name, or value
  if (typeof value === 'object') {
    // Handle ADF (Atlassian Document Format) for rich text
    if (value.type === 'doc' && value.content) {
      const textParts: string[] = [];
      const extractText = (node: any) => {
        if (node.type === 'text' && node.text) {
          textParts.push(node.text);
        }
        if (node.content && Array.isArray(node.content)) {
          node.content.forEach(extractText);
        }
      };
      extractText(value);
      const text = textParts.join(' ').slice(0, 200);
      return text || undefined;
    }
    // User objects, status, priority, etc.
    return value.displayName || value.name || value.value || undefined;
  }
  
  // Primitive values (string, number)
  if (typeof value === 'string' || typeof value === 'number') {
    return value;
  }
  
  return undefined;
}

/**
 * Convert issue to Node
 */
function issueToNode(issue: JiraIssueWithSprint, sprintIds: number[], isExternal: boolean, fieldNamesMap?: Map<string, string>): Node {
  // Determine which sprints this issue belongs to
  const issueSprintIds: number[] = [];
  if (issue.fields.sprint) {
    issueSprintIds.push(issue.fields.sprint.id);
  }

  // Extract epic key from parent (if parent is an Epic type)
  let epicKey: string | undefined;
  if (issue.fields.parent) {
    const parentType = issue.fields.parent.fields?.issuetype?.name?.toLowerCase();
    // Parent is an epic if issuetype is 'Epic' or if it's a hierarchical parent
    if (parentType === 'epic' || !parentType) {
      epicKey = issue.fields.parent.key;
    }
  }

  // Extract story points (customfield_10016 is common, but varies by instance)
  const storyPoints = issue.fields.customfield_10016 as number | undefined;

  // Build custom fields map for tooltip display
  // Skip system fields that are already handled separately
  const skipFields = new Set([
    'summary', 'issuetype', 'status', 'assignee', 'duedate', 'project', 
    'sprint', 'parent', 'issuelinks', 'priority', 'labels', 'components', 
    'reporter', 'description', 'created', 'updated',
    'creator', 'statuscategorychangedate', 'workratio', 'lastViewed',
    'aggregatetimeoriginalestimate', 'aggregatetimeestimate', 'aggregateprogress',
    'progress', 'votes', 'watches', 'thumbnail', 'subtasks', 'attachment',
    'comment', 'worklog', 'environment', 'resolution', 'resolutiondate',
    'aggregatetimespent', 'timespent', 'timeoriginalestimate', 'timeestimate'
  ]);

  const customFields: { [fieldName: string]: string | number | string[] } = {};
  
  for (const [fieldId, fieldValue] of Object.entries(issue.fields)) {
    // Skip already-handled fields
    if (skipFields.has(fieldId)) continue;
    
    // Get human-readable field name from the map, or use field ID
    const fieldName = fieldNamesMap?.get(fieldId) || fieldId;
    
    const extractedValue = extractFieldValue(fieldValue);
    if (extractedValue !== undefined) {
      customFields[fieldName] = extractedValue;
    }
  }

  return {
    key: issue.key,
    summary: issue.fields.summary,
    issueType: issue.fields.issuetype?.name,
    statusName: issue.fields.status?.name || 'Unknown',
    statusCategory: issue.fields.status?.statusCategory?.key,
    assigneeDisplayName: issue.fields.assignee?.displayName,
    assigneeAccountId: issue.fields.assignee?.accountId,
    dueDate: issue.fields.duedate,
    sprintIds: issueSprintIds.length > 0 ? issueSprintIds : (isExternal ? [] : sprintIds),
    projectKey: issue.fields.project?.key,
    isExternal,
    riskFlags: [],  // Will be calculated after all nodes and edges are built
    epicKey,
    // Additional fields for hover tooltip
    priority: issue.fields.priority?.name,
    labels: issue.fields.labels || [],
    components: issue.fields.components?.map((c: any) => c.name) || [],
    reporterDisplayName: issue.fields.reporter?.displayName,
    storyPoints,
    customFields
  };
}

/**
 * Calculate risk flags for all nodes based on rules:
 * - BLOCKED: Has incoming dependency from a not-Done node
 * - NO_ASSIGNEE: Missing assignee (only for non-external, non-done nodes)
 * - NO_DUE_DATE: Missing due date (only for non-external, non-done nodes)
 * - OVERDUE: Past due date and not Done
 */
function calculateRiskFlags(nodesMap: Map<string, Node>, edges: Edge[]): void {
  const now = new Date();
  
  // Build reverse adjacency: for each node, find nodes that block it
  const blockedBy = new Map<string, string[]>();
  for (const edge of edges) {
    if (!blockedBy.has(edge.to)) {
      blockedBy.set(edge.to, []);
    }
    blockedBy.get(edge.to)!.push(edge.from);
  }
  
  // Iterate using Array.from to avoid downlevelIteration requirement
  const entries = Array.from(nodesMap.entries());
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i][0];
    const node = entries[i][1];
    const flags: string[] = [];
    const isDone = node.statusCategory === 'done';
    
    // Skip external nodes for most risk flags
    if (!node.isExternal && !isDone) {
      // BLOCKED: Check if any blocker is not done
      const blockers = blockedBy.get(key) || [];
      for (let j = 0; j < blockers.length; j++) {
        const blockerKey = blockers[j];
        const blocker = nodesMap.get(blockerKey);
        if (blocker && blocker.statusCategory !== 'done') {
          flags.push('BLOCKED');
          break;  // Only need one flag
        }
      }
      
      // NO_ASSIGNEE: Missing assignee
      if (!node.assigneeDisplayName && !node.assigneeAccountId) {
        flags.push('NO_ASSIGNEE');
      }
      
      // NO_DUE_DATE: Missing due date
      if (!node.dueDate) {
        flags.push('NO_DUE_DATE');
      }
      
      // OVERDUE: Past due date
      if (node.dueDate) {
        const dueDate = new Date(node.dueDate);
        if (dueDate < now) {
          flags.push('OVERDUE');
        }
      }
    }
    
    node.riskFlags = flags;
  }
}

/**
 * Fetch field metadata to get human-readable field names
 */
async function fetchFieldNames(): Promise<Map<string, string>> {
  const fieldNamesMap = new Map<string, string>();
  
  try {
    const response = await api.asApp().requestJira(route`/rest/api/3/field`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' }
    });

    if (response.ok) {
      const fields = await response.json() as Array<{ id: string; name: string }>;
      for (const field of fields) {
        fieldNamesMap.set(field.id, field.name);
      }
      console.log(`Fetched ${fieldNamesMap.size} field names`);
    } else {
      console.warn(`Failed to fetch field names: ${response.status}`);
    }
  } catch (error) {
    console.warn('Error fetching field names:', error);
  }
  
  return fieldNamesMap;
}

// Additional filter type for getSprintGraph
interface AdditionalFilter {
  fieldId: string;
  operator: string;  // '=', '!=', '~', '!~', 'in', 'not in', 'is', 'is not'
  value: string;
}

resolver.define('getSprintGraph', async (req): Promise<{ success: boolean; data?: GraphResponse; error?: string }> => {
  try {
    const { sprintIds, projectKeys, types, statuses, additionalFilters } = req.payload as { 
      sprintIds?: number[]; 
      projectKeys?: string[];
      types?: string[];
      statuses?: string[];
      additionalFilters?: AdditionalFilter[];
    };

    // Require either sprintIds OR projectKeys
    const hasSprintIds = sprintIds && sprintIds.length > 0;
    const hasProjectKeys = projectKeys && projectKeys.length > 0;
    
    if (!hasSprintIds && !hasProjectKeys) {
      return { success: false, error: 'Either sprintIds or projectKeys array is required' };
    }

    if (hasSprintIds) {
      console.log(`Building graph for ${sprintIds!.length} sprints: ${sprintIds!.join(', ')}`);
    } else {
      console.log(`Building graph for ${projectKeys!.length} projects: ${projectKeys!.join(', ')}`);
    }
    if (types && types.length > 0) {
      console.log(`Filtering by types: ${types.join(', ')}`);
    }
    if (statuses && statuses.length > 0) {
      console.log(`Filtering by statuses: ${statuses.join(', ')}`);
    }
    if (additionalFilters && additionalFilters.length > 0) {
      console.log(`With ${additionalFilters.length} additional filters:`, additionalFilters);
    }
    const startTime = Date.now();
    
    // Fetch field names mapping for custom field display
    const fieldNamesMap = await fetchFieldNames();

    // Step 1: Fetch issues - either by sprints or by projects
    let allSprintIssues: JiraIssueWithSprint[];
    
    if (hasSprintIds) {
      // Fetch from sprints IN PARALLEL
      const sprintIssuePromises = sprintIds!.map(sprintId => fetchSprintIssues(sprintId));
      const sprintIssueArrays = await Promise.all(sprintIssuePromises);
      allSprintIssues = sprintIssueArrays.flat();
      console.log(`Fetched ${allSprintIssues.length} issues from ${sprintIds!.length} sprints in ${Date.now() - startTime}ms`);
    } else {
      // Fetch by project keys using JQL
      allSprintIssues = await fetchProjectIssues(projectKeys!);
      console.log(`Fetched ${allSprintIssues.length} issues from ${projectKeys!.length} projects in ${Date.now() - startTime}ms`);
    }

    // Helper: Map Jira issue type to our type categories (Epic, Story, Bug)
    const mapIssueTypeToCategory = (issueTypeName: string): string => {
      const lowered = issueTypeName.toLowerCase();
      if (lowered === 'epic') return 'Epic';
      if (lowered === 'story' || lowered === 'task') return 'Story';
      if (lowered === 'bug') return 'Bug';
      return issueTypeName;
    };

    // Step 2: Apply type and status filters with smart parent preservation
    let filteredSprintIssues = allSprintIssues;
    
    // If types or statuses filters are specified, apply them with parent preservation
    if ((types && types.length > 0) || (statuses && statuses.length > 0)) {
      console.log('Applying type/status filters to', allSprintIssues.length, 'issues');
      
      // Helper function to check if an issue matches type and status filters
      const issueMatchesTypeAndStatus = (issue: JiraIssueWithSprint): boolean => {
        // Type filter
        if (types && types.length > 0) {
          const issueCategory = mapIssueTypeToCategory(issue.fields.issuetype.name);
          if (!types.includes(issueCategory)) {
            return false;
          }
        }
        
        // Status filter
        if (statuses && statuses.length > 0) {
          const issueStatus = issue.fields.status.name;
          if (!statuses.includes(issueStatus)) {
            return false;
          }
        }
        
        return true;
      };
      
      // Step 1: Find all issues that directly match the type/status filters
      const directlyMatchingKeys = new Set<string>();
      for (const issue of allSprintIssues) {
        if (issueMatchesTypeAndStatus(issue)) {
          directlyMatchingKeys.add(issue.key);
        }
      }
      console.log(`Issues directly matching type/status filters: ${directlyMatchingKeys.size}`);
      
      // Step 2: Collect parent keys that should be preserved (have matching children)
      // IMPORTANT: Only preserve parents that match the type filter (if active)
      const parentsToPreserve = new Set<string>();
      for (const issue of allSprintIssues) {
        if (directlyMatchingKeys.has(issue.key) && issue.fields.parent) {
          const parentKey = issue.fields.parent.key;
          const parentIssue = allSprintIssues.find(i => i.key === parentKey);
          
          // Only preserve parent if type filter allows it
          if (parentIssue) {
            if (types && types.length > 0) {
              const parentCategory = mapIssueTypeToCategory(parentIssue.fields.issuetype.name);
              if (types.includes(parentCategory)) {
                parentsToPreserve.add(parentKey);
              }
            } else {
              // No type filter - preserve all parents
              parentsToPreserve.add(parentKey);
            }
          }
        }
      }
      
      // Step 3: Recursively add all ancestors of preserved parents (respecting type filters)
      let currentLevelParents = Array.from(parentsToPreserve);
      while (currentLevelParents.length > 0) {
        const nextLevelParents = [];
        for (const parentKey of currentLevelParents) {
          const parentIssue = allSprintIssues.find(i => i.key === parentKey);
          if (parentIssue && parentIssue.fields.parent) {
            const grandParentKey = parentIssue.fields.parent.key;
            const grandParentIssue = allSprintIssues.find(i => i.key === grandParentKey);
            
            if (grandParentIssue && !parentsToPreserve.has(grandParentKey)) {
              // Only add grandparent if type filter allows it
              if (types && types.length > 0) {
                const grandParentCategory = mapIssueTypeToCategory(grandParentIssue.fields.issuetype.name);
                if (types.includes(grandParentCategory)) {
                  parentsToPreserve.add(grandParentKey);
                  nextLevelParents.push(grandParentKey);
                }
              } else {
                // No type filter - add all ancestors
                parentsToPreserve.add(grandParentKey);
                nextLevelParents.push(grandParentKey);
              }
            }
          }
        }
        currentLevelParents = nextLevelParents;
      }
      console.log(`Parent issues to preserve: ${parentsToPreserve.size}`);
      
      // Step 4: Filter to include directly matching issues + parents
      filteredSprintIssues = allSprintIssues.filter(issue =>
        directlyMatchingKeys.has(issue.key) || parentsToPreserve.has(issue.key)
      );
      console.log(`After type/status filtering: ${filteredSprintIssues.length} issues (was ${allSprintIssues.length})`);
    }

    // Step 3: Apply additional filters in memory
    let finalIssues = filteredSprintIssues;
    if (additionalFilters && additionalFilters.length > 0) {
      console.log('Applying additional filters to', filteredSprintIssues.length, 'issues');
      
      // Helper function to check if an issue matches all filters
      const issueMatchesFilters = (issue: JiraIssueWithSprint): boolean => {
        return additionalFilters.every(filter => {
          const { fieldId, operator, value } = filter;
          const fieldValue = issue.fields[fieldId as keyof typeof issue.fields];
          
          // Handle different field types and operators
          const normalizedValue = value.toLowerCase();
          
          // Get actual value(s) to compare
          let actualValues: string[] = [];
          
          if (Array.isArray(fieldValue)) {
            // Array fields (labels, components, etc.)
            actualValues = fieldValue.map((v: any) => {
              if (typeof v === 'string') return v.toLowerCase();
              if (v && typeof v === 'object' && v.name) return v.name.toLowerCase();
              if (v && typeof v === 'object' && v.value) return v.value.toLowerCase();
              return String(v).toLowerCase();
            });
          } else if (fieldValue && typeof fieldValue === 'object') {
            // Object fields (priority, resolution, user, etc.)
            const objValue = fieldValue as any;
            if (objValue.name) actualValues = [objValue.name.toLowerCase()];
            else if (objValue.displayName) actualValues = [objValue.displayName.toLowerCase()];
            else if (objValue.value) actualValues = [objValue.value.toLowerCase()];
          } else if (fieldValue != null) {
            actualValues = [String(fieldValue).toLowerCase()];
          }
          
          // Apply operator
          let matches = false;
          switch (operator) {
            case '=':
              matches = actualValues.some(v => v === normalizedValue);
              break;
            case '!=':
              matches = !actualValues.some(v => v === normalizedValue);
              break;
            case '~':  // contains
              matches = actualValues.some(v => v.includes(normalizedValue));
              break;
            case '!~':  // does not contain
              matches = !actualValues.some(v => v.includes(normalizedValue));
              break;
            case 'in':
              const inValues = normalizedValue.split(',').map(v => v.trim());
              matches = actualValues.some(v => inValues.includes(v));
              break;
            case 'not in':
              const notInValues = normalizedValue.split(',').map(v => v.trim());
              matches = !actualValues.some(v => notInValues.includes(v));
              break;
            case 'is':
              if (normalizedValue === 'empty' || normalizedValue === 'null') {
                matches = actualValues.length === 0;
              } else {
                matches = actualValues.some(v => v === normalizedValue);
              }
              break;
            case 'is not':
              if (normalizedValue === 'empty' || normalizedValue === 'null') {
                matches = actualValues.length > 0;
              } else {
                matches = !actualValues.some(v => v === normalizedValue);
              }
              break;
            default:
              matches = true;
          }
          return matches;
        });
      };
      
      // Find all issues that directly match the additional filters
      const directlyMatchingKeys = new Set<string>();
      for (const issue of filteredSprintIssues) {
        if (issueMatchesFilters(issue)) {
          directlyMatchingKeys.add(issue.key);
        }
      }
      console.log(`Issues directly matching additional filters: ${directlyMatchingKeys.size}`);
      
      // Collect parent keys that should be preserved (have matching children)
      const parentsToPreserve = new Set<string>();
      for (const issue of filteredSprintIssues) {
        if (directlyMatchingKeys.has(issue.key) && issue.fields.parent) {
          // This matching issue has a parent - preserve the parent
          parentsToPreserve.add(issue.fields.parent.key);
        }
      }
      console.log(`Parents to preserve (have matching children): ${parentsToPreserve.size}`, Array.from(parentsToPreserve));
      
      // Filter issues - keep if directly matches OR is a preserved parent
      finalIssues = filteredSprintIssues.filter(issue => {
        const directMatch = directlyMatchingKeys.has(issue.key);
        const preservedParent = parentsToPreserve.has(issue.key);
        const keep = directMatch || preservedParent;
        
        if (!keep) {
          console.log(`Issue ${issue.key} FILTERED OUT (no direct match and not a preserved parent)`);
        } else if (preservedParent && !directMatch) {
          console.log(`Issue ${issue.key} PRESERVED (parent of matching child)`);
        }
        
        return keep;
      });
      
      console.log(`After applying additional filters: ${finalIssues.length} issues (filtered out ${filteredSprintIssues.length - finalIssues.length})`);
    }

    // Deduplicate issues by key (same issue can be in multiple sprints)
    const issuesByKey = new Map<string, JiraIssueWithSprint>();
    for (const issue of finalIssues) {
      if (!issuesByKey.has(issue.key)) {
        issuesByKey.set(issue.key, issue);
      }
    }

    const sprintIssueKeys = new Set(Array.from(issuesByKey.keys()));
    const nodesMap = new Map<string, Node>();
    const edgeSet = new Set<string>();  // For edge deduplication: "from->to->type"
    const edges: Edge[] = [];
    const externalKeysToFetch = new Set<string>();
    
    // Epic collection: Map<epicKey, epicName>
    const epicsMap = new Map<string, string>();
    
    // Track parent-child relationships for hierarchy edges
    const parentChildEdges: Array<{ parentKey: string; childKey: string; childType: string }> = [];

    // Step 2: Build nodes and collect edges + external issue keys + epics
    const issuesList = Array.from(issuesByKey.values());
    for (const issue of issuesList) {
      // Create node for this sprint issue
      const node = issueToNode(issue, sprintIds, false, fieldNamesMap);
      nodesMap.set(issue.key, node);
      
      // Collect epic info and parent-child relationship
      if (issue.fields.parent) {
        const parentKey = issue.fields.parent.key;
        const parentName = issue.fields.parent.fields?.summary || parentKey;
        const parentType = issue.fields.parent.fields?.issuetype?.name?.toLowerCase();
        const childType = issue.fields.issuetype?.name || 'Issue';
        
        // Track parent-child edge
        parentChildEdges.push({ parentKey, childKey: issue.key, childType });
        
        // Only treat as epic if it's actually an Epic type
        if (parentType === 'epic' || !parentType) {
          if (!epicsMap.has(parentKey)) {
            epicsMap.set(parentKey, parentName);
          }
        }
      }

      // Process issue links - extract blocking relationships
      const issueLinks = issue.fields.issuelinks || [];
      
      for (const link of issueLinks) {
        // Skip non-blocking link types for MVP
        if (!isBlockingLink(link.type.name, link.type.inward, link.type.outward)) {
          continue;
        }
        
        let fromKey: string;
        let toKey: string;
        let linkedKey: string;
        let edgeLabel: string;
        let linkedIssuePartial: { key: string; fields?: { status?: { name: string; statusCategory?: { key: string } }; summary?: string; issuetype?: { name: string } } } | undefined;

        // Process inwardIssue links (primary)
        // Arrow goes FROM this issue TO the inward issue, with the inward label
        // Example: AI-11 "is blocked by" AI-12 → Arrow: AI-11 → AI-12, label: "is blocked by"
        if (link.inwardIssue) {
          fromKey = issue.key;
          toKey = link.inwardIssue.key;
          linkedKey = link.inwardIssue.key;
          linkedIssuePartial = link.inwardIssue;
          edgeLabel = link.type.inward;  // Use the actual inward label from API (e.g., "is blocked by")
        } else if (link.outwardIssue) {
          // Only process outward links if the linked issue is EXTERNAL (not in sprint)
          // This ensures we don't miss external dependencies
          // For internal issues, we skip - the inward link from the other issue will handle it
          if (sprintIssueKeys.has(link.outwardIssue.key)) {
            // Internal issue - skip, will be processed from the other side
            continue;
          }
          // External issue - process it since we won't see its inward link
          // Arrow goes FROM the outward issue TO this issue, with the outward label
          // Example: AI-11 "blocks" EXT-5 → Arrow: AI-11 → EXT-5, label: "blocks"
          fromKey = issue.key;
          toKey = link.outwardIssue.key;
          linkedKey = link.outwardIssue.key;
          linkedIssuePartial = link.outwardIssue;
          edgeLabel = link.type.outward;  // Use the outward label (e.g., "blocks")
        } else {
          continue;
        }

        // Avoid self-loops
        if (fromKey === toKey) {
          continue;
        }

        // Dedupe edges using Set
        const edgeKey = `${fromKey}->${toKey}->blocks`;
        if (!edgeSet.has(edgeKey)) {
          edgeSet.add(edgeKey);
          edges.push({ from: fromKey, to: toKey, type: 'blocks', label: edgeLabel });
        }

        // Track external issues to fetch
        if (!sprintIssueKeys.has(linkedKey) && !nodesMap.has(linkedKey)) {
          // Always fetch full data for external issues to get all fields (reporter, priority, etc.)
          // The partial data from issuelinks only has summary, status, issuetype
          externalKeysToFetch.add(linkedKey);
        }
      }
    }

    // Step 3: Batch fetch external issues that need full data
    if (externalKeysToFetch.size > 0) {
      console.log(`Fetching ${externalKeysToFetch.size} external issues`);
      const externalIssues = await fetchExternalIssues(Array.from(externalKeysToFetch));
      
      const processedExternalKeys = new Set<string>(); // Track which external issues we actually process
      
      for (const issue of externalIssues) {
        // Filter external issues based on type AND status filters (if active)
        if (types && types.length > 0) {
          const issueCategory = mapIssueTypeToCategory(issue.fields.issuetype.name);
          if (!types.includes(issueCategory)) {
            console.log(`Skipping external issue ${issue.key} (type ${issueCategory} not in filter)`);
            continue; // Skip this issue and don't mark as processed
          }
        }
        
        // Filter external issues based on status filter (if active)
        if (statuses && statuses.length > 0) {
          const issueStatus = issue.fields.status.name;
          if (!statuses.includes(issueStatus)) {
            console.log(`Skipping external issue ${issue.key} (status ${issueStatus} not in filter)`);
            continue; // Skip this issue and don't mark as processed
          }
        }
        
        const node = issueToNode(issue, [], true, fieldNamesMap);
        console.log(`External issue ${issue.key}: reporter=${issue.fields.reporter?.displayName}, priority=${issue.fields.priority?.name}, assignee=${issue.fields.assignee?.displayName}`);
        nodesMap.set(issue.key, node);
        processedExternalKeys.add(issue.key); // Mark as processed
        
        // Also collect epic info from external issues
        if (issue.fields.parent) {
          const parentKey = issue.fields.parent.key;
          const parentName = issue.fields.parent.fields?.summary || parentKey;
          const parentType = issue.fields.parent.fields?.issuetype?.name?.toLowerCase();
          if (parentType === 'epic' || !parentType) {
            if (!epicsMap.has(parentKey)) {
              epicsMap.set(parentKey, parentName);
            }
          }
        }
      }

      // Handle any keys that couldn't be fetched (permission issues, deleted, etc.)
      // BUT: Only create placeholders for keys that weren't filtered out by type
      const externalKeysList = Array.from(externalKeysToFetch);
      for (const key of externalKeysList) {
        if (!nodesMap.has(key) && !processedExternalKeys.has(key)) {
          // Only create placeholder if we didn't process it (either couldn't fetch OR filtered by type)
          // BUT: If types are filtered, don't create a placeholder at all - just skip it
          if (!(types && types.length > 0)) {
            // Only create placeholders when there's NO type filter
            nodesMap.set(key, {
              key,
              statusName: 'Unknown',
              sprintIds: [],
              isExternal: true,
              riskFlags: []
            });
          }
        }
      }
    }

    // Step 3b: Add parent-child hierarchy edges (Epic → Story, Story → Bug, etc.)
    for (const rel of parentChildEdges) {
      // Only create edge if both parent and child exist in our nodes
      if (nodesMap.has(rel.parentKey) && nodesMap.has(rel.childKey)) {
        const parentNode = nodesMap.get(rel.parentKey);
        const childNode = nodesMap.get(rel.childKey);
        const parentType = parentNode?.issueType?.toLowerCase() || '';
        const childType = childNode?.issueType?.toLowerCase() || '';
        
        // Skip Epic-Bug connections (not needed)
        if (parentType === 'epic' && childType === 'bug') {
          continue;
        }
        if (parentType === 'bug' && childType === 'epic') {
          continue;
        }
        
        const edgeKey = `${rel.parentKey}->${rel.childKey}->parent-child`;
        if (!edgeSet.has(edgeKey)) {
          edgeSet.add(edgeKey);
          edges.push({ 
            from: rel.parentKey, 
            to: rel.childKey, 
            type: 'parent-child', 
            label: rel.childType.toLowerCase()  // "story", "bug", "task", etc.
          });
        }
      }
    }

    // Step 4: Calculate risk flags for all nodes
    calculateRiskFlags(nodesMap, edges);

    // Step 5: Topological sort + cycle detection
    const { sortedNodes, cycleDetected, cycles } = topologicalSortWithCycleDetection(nodesMap, edges);

    // Step 6: Build epics array and groups (issues grouped by epic)
    const epics: Epic[] = Array.from(epicsMap.entries()).map(([epicKey, epicName]) => ({
      epicKey,
      epicName
    }));
    
    // Group issues by epic, ordered by topological sort
    const groupsMap = new Map<string, string[]>();  // epicKey -> issueKeys[]
    
    // Process nodes in topological order
    for (const key of sortedNodes) {
      const node = nodesMap.get(key);
      if (!node) continue;
      
      // Skip external nodes from groups (they're not in our sprints)
      if (node.isExternal) continue;
      
      const epicKey = node.epicKey || 'NO_EPIC';
      
      if (!groupsMap.has(epicKey)) {
        groupsMap.set(epicKey, []);
      }
      groupsMap.get(epicKey)!.push(key);
    }
    
    // Convert to groups array, with NO_EPIC at the end
    const groups: EpicGroup[] = [];
    const groupEntries = Array.from(groupsMap.entries());
    
    for (const [epicKey, issueKeys] of groupEntries) {
      if (epicKey !== 'NO_EPIC') {
        groups.push({ epicKey, issueKeys });
      }
    }
    
    // Add NO_EPIC group last (if exists)
    const noEpicIssues = groupsMap.get('NO_EPIC');
    if (noEpicIssues && noEpicIssues.length > 0) {
      groups.push({ epicKey: 'NO_EPIC', issueKeys: noEpicIssues });
    }

    // Filter final nodes and edges to exclude nodes that don't match type/status filters
    let finalNodes = Array.from(nodesMap.values());
    let finalEdges = edges;
    
    if ((types && types.length > 0) || (statuses && statuses.length > 0)) {
      // Filter out nodes that don't match the type/status filters
      const allowedNodeKeys = new Set<string>();
      for (const node of finalNodes) {
        if (!node.isExternal) {
          // Always keep internal nodes (they're already filtered by backend)
          allowedNodeKeys.add(node.key);
        } else {
          // For external nodes, apply type and status filters
          let isAllowed = true;
          
          // Check type filter
          if (types && types.length > 0) {
            const issueType = node.issueType?.toLowerCase() || '';
            let category = '';
            if (issueType === 'epic') category = 'Epic';
            else if (issueType === 'story' || issueType === 'task') category = 'Story';
            else if (issueType === 'bug') category = 'Bug';
            
            if (!category || !types.includes(category)) {
              isAllowed = false;
            }
          }
          
          // Check status filter
          if (isAllowed && statuses && statuses.length > 0) {
            const issueStatus = node.statusName?.trim();
            if (!statuses.includes(issueStatus)) {
              isAllowed = false;
            }
          }
          
          if (isAllowed) {
            allowedNodeKeys.add(node.key);
          }
        }
      }
      
      // Filter nodes
      finalNodes = finalNodes.filter(n => allowedNodeKeys.has(n.key));
      
      // Filter edges to only include those with both endpoints in allowed nodes
      finalEdges = edges.filter(e => allowedNodeKeys.has(e.from) && allowedNodeKeys.has(e.to));
    }

    const graphResponse: GraphResponse = {
      nodes: finalNodes,
      edges: finalEdges,
      epics,
      groups,
      sortedKeys: sortedNodes,
      cycleDetected,
      cycles: cycles.length > 0 ? cycles : undefined
    };

    const totalTime = Date.now() - startTime;
    console.log(`Graph built in ${totalTime}ms: ${graphResponse.nodes.length} nodes, ${graphResponse.edges.length} edges, ${epics.length} epics, ${groups.length} groups, cycles: ${cycleDetected}`);

    return { success: true, data: graphResponse };
  } catch (error) {
    console.error('getSprintGraph error:', error);
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error building graph' };
  }
});

// ============================================================================
// Topological Sort (Kahn's Algorithm) + Cycle Detection
// ============================================================================

interface TopologicalResult {
  sortedNodes: string[];      // Nodes in topological order (blockers first)
  cycleDetected: boolean;
  cycles: string[][];         // Detected cycle paths
}

/**
 * Performs topological sort using Kahn's algorithm.
 * Returns sorted node order (blockers come first) and detects cycles.
 * If cycles exist, returns partial ordering + cycle information.
 */
function topologicalSortWithCycleDetection(
  nodesMap: Map<string, Node>,
  edges: Edge[]
): TopologicalResult {
  // Build adjacency list and in-degree map
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  
  // Initialize all nodes with in-degree 0
  const nodeKeys = Array.from(nodesMap.keys());
  for (const key of nodeKeys) {
    adjacency.set(key, []);
    inDegree.set(key, 0);
  }
  
  // Build graph from edges
  for (const edge of edges) {
    // Ensure nodes exist in adjacency (for external nodes that might not be in nodesMap)
    if (!adjacency.has(edge.from)) {
      adjacency.set(edge.from, []);
      inDegree.set(edge.from, 0);
    }
    if (!adjacency.has(edge.to)) {
      adjacency.set(edge.to, []);
      inDegree.set(edge.to, 0);
    }
    
    adjacency.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) || 0) + 1);
  }
  
  // Kahn's algorithm: start with nodes that have no incoming edges (blockers first)
  const queue: string[] = [];
  const inDegreeEntries = Array.from(inDegree.entries());
  for (const [node, degree] of inDegreeEntries) {
    if (degree === 0) {
      queue.push(node);
    }
  }
  
  const sortedNodes: string[] = [];
  
  while (queue.length > 0) {
    const node = queue.shift()!;
    sortedNodes.push(node);
    
    const neighbors = adjacency.get(node) || [];
    for (const neighbor of neighbors) {
      const newDegree = (inDegree.get(neighbor) || 1) - 1;
      inDegree.set(neighbor, newDegree);
      if (newDegree === 0) {
        queue.push(neighbor);
      }
    }
  }
  
  // Check for cycles: if not all nodes are in sorted list, there's a cycle
  const allNodes = Array.from(inDegree.keys());
  const cycleDetected = sortedNodes.length < allNodes.length;
  
  let cycles: string[][] = [];
  
  if (cycleDetected) {
    // Find nodes involved in cycles (nodes not in sortedNodes)
    const sortedSet = new Set(sortedNodes);
    const cycleNodes = allNodes.filter(n => !sortedSet.has(n));
    
    // Use DFS to find actual cycle paths
    cycles = findCyclePaths(cycleNodes, adjacency);
    
    // Add remaining nodes to sorted list (for UI to still render them)
    for (const node of cycleNodes) {
      if (!sortedSet.has(node)) {
        sortedNodes.push(node);
      }
    }
  }
  
  return { sortedNodes, cycleDetected, cycles };
}

/**
 * Find cycle paths using DFS from nodes known to be in cycles
 */
function findCyclePaths(cycleNodes: string[], adjacency: Map<string, string[]>): string[][] {
  const cycles: string[][] = [];
  const cycleNodeSet = new Set(cycleNodes);
  const visited = new Set<string>();
  
  function dfs(startNode: string, currentNode: string, path: string[]): boolean {
    if (path.length > 0 && currentNode === startNode) {
      // Found a cycle back to start
      cycles.push([...path, startNode]);
      return true;
    }
    
    if (visited.has(currentNode) && currentNode !== startNode) {
      return false;
    }
    
    if (path.length > 0) {
      visited.add(currentNode);
    }
    path.push(currentNode);
    
    const neighbors = adjacency.get(currentNode) || [];
    for (const neighbor of neighbors) {
      // Only follow edges within cycle nodes
      if (cycleNodeSet.has(neighbor)) {
        if (neighbor === startNode && path.length > 1) {
          // Found cycle
          cycles.push([...path, startNode]);
          path.pop();
          return true;
        }
        if (!visited.has(neighbor)) {
          if (dfs(startNode, neighbor, path)) {
            path.pop();
            return true;
          }
        }
      }
    }
    
    path.pop();
    return false;
  }
  
  // Try to find at least one cycle from each unvisited cycle node
  for (const node of cycleNodes) {
    if (!visited.has(node) && cycles.length < 5) { // Limit to 5 cycles for performance
      visited.clear(); // Reset for each starting node
      dfs(node, node, []);
    }
  }
  
  // Deduplicate cycles (same cycle can be found from different starting points)
  const uniqueCycles: string[][] = [];
  const cycleSignatures = new Set<string>();
  
  for (const cycle of cycles) {
    // Normalize cycle: find minimum element and rotate to start there
    if (cycle.length < 2) continue;
    
    const cycleWithoutLast = cycle.slice(0, -1); // Remove the repeated last element
    const minIdx = cycleWithoutLast.indexOf(
      cycleWithoutLast.reduce((min, curr) => curr < min ? curr : min)
    );
    const normalized = [
      ...cycleWithoutLast.slice(minIdx),
      ...cycleWithoutLast.slice(0, minIdx),
      cycleWithoutLast[minIdx] // Add back the closing element
    ];
    
    const signature = normalized.join('->');
    if (!cycleSignatures.has(signature)) {
      cycleSignatures.add(signature);
      uniqueCycles.push(cycle);
    }
  }
  
  return uniqueCycles;
}

// ============================================================================
// "More Filters" Feature - Get available Jira fields
// ============================================================================
interface JiraField {
  id: string;
  name: string;
  custom: boolean;
  orderable: boolean;
  navigable: boolean;
  searchable: boolean;
  clauseNames: string[];
  schema?: {
    type: string;
    system?: string;
    custom?: string;
    customId?: number;
    items?: string;
  };
}

// Map Jira field schema to our simplified type
function mapFieldType(field: JiraField): AvailableField['type'] {
  const schema = field.schema;
  if (!schema) return 'text';
  
  const type = schema.type;
  const customType = schema.custom || '';
  
  // User types
  if (type === 'user' || customType.includes('user')) return 'user';
  
  // Date types
  if (type === 'date' || type === 'datetime') return 'date';
  
  // Number types
  if (type === 'number') return 'number';
  
  // Array types (multi-select)
  if (type === 'array') {
    const items = schema.items;
    if (items === 'string' || items === 'option') return 'multi-select';
    if (items === 'user') return 'user';
    return 'multi-select';
  }
  
  // Option types (single select)
  if (type === 'option' || customType.includes('select')) return 'select';
  
  // Priority, status, etc.
  if (type === 'priority' || type === 'status' || type === 'issuetype' || type === 'resolution') return 'select';
  
  return 'text';
}

// Fields that are useful for filtering
const USEFUL_FILTER_FIELDS = new Set([
  'labels', 'components', 'priority', 'resolution', 'reporter', 
  'creator', 'fixVersions', 'versions', 'environment', 'assignee'
]);

// Fields to exclude from "More Filters" (already handled elsewhere or not useful)
const EXCLUDED_FIELDS = new Set([
  'summary', 'description', 'comment', 'attachment', 'issuelinks',
  'subtasks', 'worklog', 'timetracking', 'aggregatetimeoriginalestimate',
  'aggregatetimeestimate', 'aggregateprogress', 'progress', 'votes', 'watches',
  'thumbnail', 'project', 'issuetype', 'status', 'sprint', 'parent',
  'duedate', 'created', 'updated', 'resolutiondate', 'statuscategorychangedate',
  'lastViewed', 'workratio', 'timespent', 'timeoriginalestimate', 'timeestimate',
  'aggregatetimespent', 'issuekey', 'key'
]);

resolver.define('getAvailableFields', async (): Promise<{ success: boolean; data?: AvailableField[]; error?: string }> => {
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/field`,
      { headers: { 'Accept': 'application/json' } }
    );
    
    const fields = await handleJiraResponse<JiraField[]>(response);
    
    // Filter and map to AvailableField
    const availableFields: AvailableField[] = [];
    
    for (const field of fields) {
      // Skip excluded fields
      if (EXCLUDED_FIELDS.has(field.id)) continue;
      
      // Include if searchable and (useful field or custom field)
      if (field.searchable && (USEFUL_FILTER_FIELDS.has(field.id) || field.custom)) {
        availableFields.push({
          id: field.id,
          name: field.name,
          type: mapFieldType(field),
          searchable: field.searchable
        });
      }
    }
    
    // Sort: system fields first (alphabetically), then custom fields (alphabetically)
    availableFields.sort((a, b) => {
      const aIsCustom = a.id.startsWith('customfield_');
      const bIsCustom = b.id.startsWith('customfield_');
      if (aIsCustom !== bIsCustom) return aIsCustom ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
    
    console.log(`getAvailableFields: returning ${availableFields.length} fields`);
    return { success: true, data: availableFields };
  } catch (err: any) {
    console.error('getAvailableFields error:', err);
    return { success: false, error: err.message };
  }
});

// ============================================================================
// Get field values (for select/multi-select fields)
// ============================================================================
resolver.define('getFieldValues', async (req): Promise<{ success: boolean; data?: string[]; error?: string }> => {
  try {
    const { fieldId, projectKeys } = req.payload as { fieldId: string; projectKeys?: string[] };
    
    if (!fieldId) {
      return { success: false, error: 'fieldId is required' };
    }
    
    let values: string[] = [];
    
    // Handle specific field types
    if (fieldId === 'labels') {
      // Fetch all labels
      const response = await api.asUser().requestJira(
        route`/rest/api/3/label`,
        { headers: { 'Accept': 'application/json' } }
      );
      const data = await handleJiraResponse<{ values: string[]; total: number }>(response);
      values = data.values || [];
    } else if (fieldId === 'assignee' || fieldId === 'reporter' || fieldId === 'creator') {
      // Fetch assignable users - return empty to let user type (user picker is complex)
      // Users will type the display name and we'll match against it
      // We can try to get some users, but the API requires a project context
      if (projectKeys && projectKeys.length > 0) {
        try {
          const allUsers = new Set<string>();
          for (const projectKey of projectKeys) {
            const response = await api.asUser().requestJira(
              route`/rest/api/3/user/assignable/search?project=${projectKey}&maxResults=100`,
              { headers: { 'Accept': 'application/json' } }
            );
            const users = await handleJiraResponse<Array<{ displayName: string }>>(response);
            users.forEach(u => allUsers.add(u.displayName));
          }
          values = Array.from(allUsers).sort();
        } catch (e) {
          console.log(`Could not fetch users for ${fieldId}, will use text input`);
        }
      }
    } else if (fieldId === 'priority') {
      // Fetch priorities
      const response = await api.asUser().requestJira(
        route`/rest/api/3/priority`,
        { headers: { 'Accept': 'application/json' } }
      );
      const priorities = await handleJiraResponse<Array<{ name: string }>>(response);
      values = priorities.map(p => p.name);
    } else if (fieldId === 'resolution') {
      // Fetch resolutions
      const response = await api.asUser().requestJira(
        route`/rest/api/3/resolution`,
        { headers: { 'Accept': 'application/json' } }
      );
      const resolutions = await handleJiraResponse<Array<{ name: string }>>(response);
      values = resolutions.map(r => r.name);
    } else if (fieldId === 'components' && projectKeys && projectKeys.length > 0) {
      // Fetch components for projects
      const allComponents = new Set<string>();
      for (const projectKey of projectKeys) {
        try {
          const response = await api.asUser().requestJira(
            route`/rest/api/3/project/${projectKey}/components`,
            { headers: { 'Accept': 'application/json' } }
          );
          const components = await handleJiraResponse<Array<{ name: string }>>(response);
          components.forEach(c => allComponents.add(c.name));
        } catch (e) {
          // Ignore project-specific errors
        }
      }
      values = Array.from(allComponents).sort();
    } else if (fieldId === 'fixVersions' && projectKeys && projectKeys.length > 0) {
      // Fetch fix versions for projects
      const allVersions = new Set<string>();
      for (const projectKey of projectKeys) {
        try {
          const response = await api.asUser().requestJira(
            route`/rest/api/3/project/${projectKey}/versions`,
            { headers: { 'Accept': 'application/json' } }
          );
          const versions = await handleJiraResponse<Array<{ name: string }>>(response);
          versions.forEach(v => allVersions.add(v.name));
        } catch (e) {
          // Ignore project-specific errors
        }
      }
      values = Array.from(allVersions).sort();
    } else if (fieldId.startsWith('customfield_')) {
      // For custom fields, try to get options from the field configuration
      // This is a best-effort approach - not all custom fields have options
      try {
        const response = await api.asUser().requestJira(
          route`/rest/api/3/field/${fieldId}/context`,
          { headers: { 'Accept': 'application/json' } }
        );
        const contextData = await handleJiraResponse<{ values: Array<{ id: string }> }>(response);
        
        if (contextData.values && contextData.values.length > 0) {
          const contextId = contextData.values[0].id;
          const optionsResponse = await api.asUser().requestJira(
            route`/rest/api/3/field/${fieldId}/context/${contextId}/option`,
            { headers: { 'Accept': 'application/json' } }
          );
          const optionsData = await handleJiraResponse<{ values: Array<{ value: string }> }>(optionsResponse);
          values = (optionsData.values || []).map(o => o.value);
        }
      } catch (e) {
        // Custom field options not available - return empty (user will type value)
        console.log(`Could not fetch options for ${fieldId}, will use text input`);
      }
    }
    
    console.log(`getFieldValues for ${fieldId}: returning ${values.length} values`);
    return { success: true, data: values };
  } catch (err: any) {
    console.error('getFieldValues error:', err);
    return { success: false, error: err.message };
  }
});

// ============================================================================
// Save/Load User Configuration (using Forge Storage)
// ============================================================================
resolver.define('saveUserConfig', async (req): Promise<{ success: boolean; error?: string }> => {
  try {
    const { config, configName, setAsDefault } = req.payload as { 
      config: SavedConfig; 
      configName?: string;
      setAsDefault?: boolean;
    };
    
    if (!config) {
      return { success: false, error: 'config is required' };
    }
    
    // Use a default key if no name provided, or use the configName as key
    const name = configName || 'default';
    const storageKey = `sprintflow-config-${name}`;
    
    config.savedAt = new Date().toISOString();
    
    await storage.set(storageKey, config);
    
    // Also update the list of saved config names
    const configListKey = 'sprintflow-config-list';
    let configList: string[] = [];
    try {
      configList = (await storage.get(configListKey)) || [];
    } catch (e) {
      configList = [];
    }
    
    if (!configList.includes(name)) {
      configList.push(name);
      await storage.set(configListKey, configList);
    }
    
    // Handle setting as default
    if (setAsDefault) {
      await storage.set('sprintflow-default-config-name', name);
      console.log(`saveUserConfig: set "${name}" as default config`);
    }
    
    console.log(`saveUserConfig: saved config "${name}"`);
    return { success: true };
  } catch (err: any) {
    console.error('saveUserConfig error:', err);
    return { success: false, error: err.message };
  }
});

resolver.define('loadUserConfig', async (req): Promise<{ success: boolean; data?: SavedConfig; error?: string }> => {
  try {
    const { configName } = req.payload as { configName?: string };
    
    const storageKey = configName ? `sprintflow-config-${configName}` : 'sprintflow-config-default';
    
    const config = await storage.get(storageKey) as SavedConfig | undefined;
    
    if (!config) {
      return { success: true, data: undefined }; // No saved config is not an error
    }
    
    console.log(`loadUserConfig: loaded config "${configName || 'default'}"`);
    return { success: true, data: config };
  } catch (err: any) {
    console.error('loadUserConfig error:', err);
    return { success: false, error: err.message };
  }
});

resolver.define('getDefaultConfigName', async (): Promise<{ success: boolean; data?: string; error?: string }> => {
  try {
    const defaultName = await storage.get('sprintflow-default-config-name') as string | undefined;
    console.log(`getDefaultConfigName: "${defaultName || 'none'}"`);
    return { success: true, data: defaultName };
  } catch (err: any) {
    console.error('getDefaultConfigName error:', err);
    return { success: false, error: err.message };
  }
});

resolver.define('listSavedConfigs', async (): Promise<{ success: boolean; data?: { configs: string[]; defaultConfig?: string }; error?: string }> => {
  try {
    const configListKey = 'sprintflow-config-list';
    const configList: string[] = (await storage.get(configListKey)) || [];
    const defaultConfig = await storage.get('sprintflow-default-config-name') as string | undefined;
    
    console.log(`listSavedConfigs: found ${configList.length} configs, default: ${defaultConfig || 'none'}`);
    return { success: true, data: { configs: configList, defaultConfig } };
  } catch (err: any) {
    console.error('listSavedConfigs error:', err);
    return { success: false, error: err.message };
  }
});

resolver.define('deleteUserConfig', async (req): Promise<{ success: boolean; error?: string }> => {
  try {
    const { configName } = req.payload as { configName: string };
    
    if (!configName) {
      return { success: false, error: 'configName is required' };
    }
    
    const storageKey = `sprintflow-config-${configName}`;
    await storage.delete(storageKey);
    
    // Update the list
    const configListKey = 'sprintflow-config-list';
    let configList: string[] = [];
    try {
      configList = (await storage.get(configListKey)) || [];
    } catch (e) {
      configList = [];
    }
    
    const updatedList = configList.filter(name => name !== configName);
    await storage.set(configListKey, updatedList);
    
    console.log(`deleteUserConfig: deleted config "${configName}"`);
    return { success: true };
  } catch (err: any) {
    console.error('deleteUserConfig error:', err);
    return { success: false, error: err.message };
  }
});

// ============================================================================
// Legacy endpoint (keep for backwards compatibility)
// ============================================================================
resolver.define('getText', (req) => {
  console.log(req);
  return 'Hello, world!';
});

export const handler = resolver.getDefinitions();
