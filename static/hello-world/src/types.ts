/**
 * SprintFlow Dependency Graph Types
 * Shared types for frontend UI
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
}

export interface Edge {
  from: string;
  to: string;
  type: 'blocks' | 'relates' | 'unknown';
}

export interface GraphResponse {
  nodes: Node[];
  edges: Edge[];
  sortedKeys: string[];      // Topologically sorted node keys (blockers first)
  cycleDetected: boolean;
  cycles?: string[][];        // Cycle paths if detected
}
