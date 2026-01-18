/**
 * SprintFlow Dependency Graph Types
 * Shared types for backend resolvers
 */

export interface Node {
  key: string;
  summary?: string;
  issueType?: string;
  statusName: string;
  statusCategory?: string;
  assigneeDisplayName?: string;
  assigneeAccountId?: string;
  dueDate?: string;
  sprintIds: number[];
  projectKey?: string;
  isExternal?: boolean;
  riskFlags?: string[];  // BLOCKED, NO_ASSIGNEE, DUE_SOON
  epicKey?: string;      // Parent epic key, or undefined if no epic
  // Additional fields for hover tooltip
  priority?: string;
  labels?: string[];
  components?: string[];
  reporterDisplayName?: string;
  storyPoints?: number;
  // Custom fields map: fieldName -> value (for tooltip display)
  customFields?: { [fieldName: string]: string | number | string[] };
}

export interface Edge {
  from: string;
  to: string;
  type: 'blocks' | 'blocked-by' | 'parent-child' | 'relates' | 'unknown';
  label?: string;  // Human-readable label for the edge
}

export interface Epic {
  epicKey: string;
  epicName: string;
}

export interface EpicGroup {
  epicKey: string;  // 'NO_EPIC' if no epic assigned
  issueKeys: string[];  // Ordered by topological sort
}

export interface GraphResponse {
  nodes: Node[];
  edges: Edge[];
  epics: Epic[];              // Deduplicated epic collection
  groups: EpicGroup[];        // Issues grouped by epic
  sortedKeys: string[];       // Topologically sorted node keys (blockers first)
  cycleDetected: boolean;
  cycles?: string[][];        // Cycle paths if detected
}
