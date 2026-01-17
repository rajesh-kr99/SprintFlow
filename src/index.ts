import Resolver from '@forge/resolver';
import api, { route, Response as ForgeResponse } from '@forge/api';
import { Node, Edge, Epic, EpicGroup, GraphResponse } from './types';

const resolver = new Resolver();

// ============================================================================
// Type Definitions (declared early for cache typing)
// ============================================================================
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

const GRAPH_FIELDS = 'summary,issuetype,status,assignee,duedate,project,sprint,parent,issuelinks,priority,labels,components,reporter,description,customfield_10016';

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
    
    let startAt = 0;
    const maxResults = 100;
    let hasMore = true;

    while (hasMore) {
      const queryParams = new URLSearchParams({
        jql: jql,
        startAt: String(startAt),
        maxResults: String(maxResults),
        fields: GRAPH_FIELDS
      });
      
      const response = await api.asUser().requestJira(
        route`/rest/api/3/search?${queryParams}`,
        { headers: { 'Accept': 'application/json' } }
      );
      const data = await handleJiraResponse<SearchResponse>(response);

      allIssues.push(...data.issues);
      startAt += data.issues.length;
      hasMore = startAt < data.total;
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
 * Convert issue to Node
 */
function issueToNode(issue: JiraIssueWithSprint, sprintIds: number[], isExternal: boolean): Node {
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

  // Extract description snippet (first 150 chars, strip ADF formatting)
  let descriptionSnippet: string | undefined;
  if (issue.fields.description) {
    // Handle ADF (Atlassian Document Format) - extract text content
    if (typeof issue.fields.description === 'object' && issue.fields.description.content) {
      const textParts: string[] = [];
      const extractText = (node: any) => {
        if (node.type === 'text' && node.text) {
          textParts.push(node.text);
        }
        if (node.content && Array.isArray(node.content)) {
          node.content.forEach(extractText);
        }
      };
      extractText(issue.fields.description);
      descriptionSnippet = textParts.join(' ').slice(0, 150);
    } else if (typeof issue.fields.description === 'string') {
      descriptionSnippet = issue.fields.description.slice(0, 150);
    }
    if (descriptionSnippet && descriptionSnippet.length === 150) {
      descriptionSnippet += '...';
    }
  }

  // Extract story points (customfield_10016 is common, but varies by instance)
  const storyPoints = issue.fields.customfield_10016 as number | undefined;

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
    descriptionSnippet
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

resolver.define('getSprintGraph', async (req): Promise<{ success: boolean; data?: GraphResponse; error?: string }> => {
  try {
    const { sprintIds } = req.payload as { sprintIds: number[] };

    if (!sprintIds || sprintIds.length === 0) {
      return { success: false, error: 'sprintIds array is required' };
    }

    console.log(`Building graph for ${sprintIds.length} sprints: ${sprintIds.join(', ')}`);
    const startTime = Date.now();

    // Step 1: Fetch issues from all selected sprints IN PARALLEL
    const sprintIssuePromises = sprintIds.map(sprintId => fetchSprintIssues(sprintId));
    const sprintIssueArrays = await Promise.all(sprintIssuePromises);
    
    // Flatten all sprint issues
    const allSprintIssues = sprintIssueArrays.flat();

    console.log(`Fetched ${allSprintIssues.length} issues from ${sprintIds.length} sprints in ${Date.now() - startTime}ms`);

    // Deduplicate issues by key (same issue can be in multiple sprints)
    const issuesByKey = new Map<string, JiraIssueWithSprint>();
    for (const issue of allSprintIssues) {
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
      const node = issueToNode(issue, sprintIds, false);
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
          // Create a placeholder node with partial data from the link
          if (linkedIssuePartial?.fields) {
            nodesMap.set(linkedKey, {
              key: linkedKey,
              summary: linkedIssuePartial.fields.summary,
              issueType: linkedIssuePartial.fields.issuetype?.name,
              statusName: linkedIssuePartial.fields.status?.name || 'Unknown',
              statusCategory: linkedIssuePartial.fields.status?.statusCategory?.key,
              sprintIds: [],
              isExternal: true
            });
          } else {
            // No partial data available, need to fetch
            externalKeysToFetch.add(linkedKey);
          }
        }
      }
    }

    // Step 3: Batch fetch external issues that need full data
    if (externalKeysToFetch.size > 0) {
      console.log(`Fetching ${externalKeysToFetch.size} external issues`);
      const externalIssues = await fetchExternalIssues(Array.from(externalKeysToFetch));
      
      for (const issue of externalIssues) {
        const node = issueToNode(issue, [], true);
        nodesMap.set(issue.key, node);
        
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
      const externalKeysList = Array.from(externalKeysToFetch);
      for (const key of externalKeysList) {
        if (!nodesMap.has(key)) {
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

    const graphResponse: GraphResponse = {
      nodes: Array.from(nodesMap.values()),
      edges,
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
// Legacy endpoint (keep for backwards compatibility)
// ============================================================================
resolver.define('getText', (req) => {
  console.log(req);
  return 'Hello, world!';
});

export const handler = resolver.getDefinitions();
