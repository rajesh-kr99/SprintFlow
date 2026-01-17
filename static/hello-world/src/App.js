import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { invoke, view, router } from '@forge/bridge';
import ReactFlow, {
  Controls,
  Background,
  MarkerType,
  useNodesState,
  useEdgesState,
} from 'reactflow';
import 'reactflow/dist/style.css';
import './App.css';

// Type definitions (matching backend types.ts)
/**
 * @typedef {Object} Project
 * @property {string} id
 * @property {string} key
 * @property {string} name
 */

/**
 * @typedef {Object} MultiProjectSprintOption
 * @property {number} sprintId
 * @property {string} sprintName
 * @property {string} label
 * @property {string} state
 * @property {string} [startDate]
 * @property {string} [endDate]
 * @property {string} [boardName]
 * @property {string[]} projectKeysMatched
 */

/**
 * @typedef {Object} Node
 * @property {string} key
 * @property {string} [summary]
 * @property {string} [issueType]
 * @property {string} statusName
 * @property {string} [statusCategory]
 * @property {string} [assigneeDisplayName]
 * @property {number[]} sprintIds
 * @property {boolean} [isExternal]
 * @property {string} [epicKey]
 * @property {string[]} [riskFlags]
 */

/**
 * @typedef {Object} Edge
 * @property {string} from
 * @property {string} to
 * @property {string} type
 */

/**
 * @typedef {Object} Epic
 * @property {string} epicKey
 * @property {string} epicName
 */

/**
 * @typedef {Object} EpicGroup
 * @property {string} epicKey
 * @property {string[]} issueKeys
 */

/**
 * @typedef {Object} GraphResponse
 * @property {Node[]} nodes
 * @property {Edge[]} edges
 * @property {Epic[]} epics
 * @property {EpicGroup[]} groups
 * @property {string[]} sortedKeys
 * @property {boolean} cycleDetected
 * @property {string[][]} [cycles]
 */

function App() {
  // ========== Selection State (Simplified - no Sprint Sets) ==========
  const [projects, setProjects] = useState([]);
  const [sprints, setSprints] = useState([]);  // MultiProjectSprintOption[]
  
  // Multi-select for both projects and sprints
  const [selectedProjects, setSelectedProjects] = useState([]);  // string[] of project keys
  const [selectedSprints, setSelectedSprints] = useState([]);    // number[] of sprint IDs
  
  // UI state
  const [graphData, setGraphData] = useState(null);
  const [siteUrl, setSiteUrl] = useState('');
  const [showExternalNodes, setShowExternalNodes] = useState(true);
  
  // Dropdown open states for multi-select
  const [projectsDropdownOpen, setProjectsDropdownOpen] = useState(false);
  const [sprintsDropdownOpen, setSprintsDropdownOpen] = useState(false);
  
  // Refs for click-outside detection
  const projectsDropdownRef = useRef(null);
  const sprintsDropdownRef = useRef(null);
  
  // Loading states
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingSprints, setLoadingSprints] = useState(false);
  const [loadingGraph, setLoadingGraph] = useState(false);
  
  // Error state
  const [error, setError] = useState(null);

  // ========== Sprint metadata map for visualization ==========
  const [sprintMetadata, setSprintMetadata] = useState(new Map());

  // Get site URL on mount
  useEffect(() => {
    async function fetchContext() {
      try {
        const context = await view.getContext();
        console.log('Forge context:', context);
        if (context?.siteUrl) {
          setSiteUrl(context.siteUrl);
          console.log('Using siteUrl from context:', context.siteUrl);
        } else {
          // Fallback to window.location.origin
          const fallbackUrl = window.location.origin;
          setSiteUrl(fallbackUrl);
          console.log('Using fallback URL:', fallbackUrl);
        }
      } catch (err) {
        console.warn('Could not get context, using fallback URL', err);
        setSiteUrl(window.location.origin);
      }
    }
    fetchContext();
  }, []);

  // Helper to build issue URL
  const getIssueUrl = useCallback((issueKey) => {
    if (!siteUrl) return '#';
    return `${siteUrl}/browse/${issueKey}`;
  }, [siteUrl]);

  // Load projects on mount
  useEffect(() => {
    async function fetchProjects() {
      setLoadingProjects(true);
      setError(null);
      try {
        const result = await invoke('getProjects');
        if (result.success) {
          setProjects(result.data || []);
        } else {
          setError({ title: 'Failed to load projects', message: result.error });
        }
      } catch (err) {
        setError({ title: 'Failed to load projects', message: err.message });
      } finally {
        setLoadingProjects(false);
      }
    }
    fetchProjects();
  }, []);

  // Click-outside handler to close dropdowns
  useEffect(() => {
    function handleClickOutside(event) {
      if (projectsDropdownRef.current && !projectsDropdownRef.current.contains(event.target)) {
        setProjectsDropdownOpen(false);
      }
      if (sprintsDropdownRef.current && !sprintsDropdownRef.current.contains(event.target)) {
        setSprintsDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Load sprints when selected projects change (multi-project support)
  useEffect(() => {
    if (selectedProjects.length === 0) {
      setSprints([]);
      setSelectedSprints([]);
      return;
    }

    async function fetchSprintsForProjects() {
      setLoadingSprints(true);
      setError(null);
      
      try {
        const result = await invoke('getSprintsForProjects', { projectKeys: selectedProjects });
        if (result.success) {
          const newSprints = result.data || [];
          setSprints(newSprints);
          
          // Preserve existing selections that are still valid
          const newSprintIds = new Set(newSprints.map(s => s.sprintId));
          setSelectedSprints(prev => {
            const validPrevSelections = prev.filter(id => newSprintIds.has(id));
            // If we have valid selections, keep them; otherwise auto-select active
            if (validPrevSelections.length > 0) {
              return validPrevSelections;
            }
            // Auto-select active sprints only if no prior selection
            const activeSprints = newSprints.filter(s => s.state === 'active');
            return activeSprints.map(s => s.sprintId);
          });
          
          // Update sprint metadata
          const newMetadata = new Map();
          for (const s of newSprints) {
            newMetadata.set(s.sprintId, {
              name: s.sprintName,
              projectKeys: s.projectKeysMatched,
              boardName: s.boardName
            });
          }
          setSprintMetadata(newMetadata);
        } else {
          setError({ title: 'Failed to load sprints', message: result.error });
        }
      } catch (err) {
        setError({ title: 'Failed to load sprints', message: err.message });
      } finally {
        setLoadingSprints(false);
      }
    }
    fetchSprintsForProjects();
  }, [selectedProjects]);

  // Handle project checkbox toggle
  const handleProjectToggle = useCallback((projectKey) => {
    setSelectedProjects(prev => {
      if (prev.includes(projectKey)) {
        return prev.filter(k => k !== projectKey);
      } else {
        return [...prev, projectKey];
      }
    });
  }, []);

  // Handle sprint checkbox toggle
  const handleSprintToggle = useCallback((sprintId) => {
    setSelectedSprints(prev => {
      if (prev.includes(sprintId)) {
        return prev.filter(id => id !== sprintId);
      } else {
        return [...prev, sprintId];
      }
    });
  }, []);

  // Load graph data
  const handleLoadFlow = useCallback(async () => {
    if (selectedSprints.length === 0) {
      setError({ title: 'No sprints selected', message: 'Please select at least one sprint to visualize.' });
      return;
    }

    setLoadingGraph(true);
    setError(null);
    setGraphData(null);

    try {
      const result = await invoke('getSprintGraph', { sprintIds: selectedSprints });
      if (result.success) {
        setGraphData(result.data);
      } else {
        setError({ title: 'Failed to load dependency graph', message: result.error });
      }
    } catch (err) {
      setError({ title: 'Failed to load dependency graph', message: err.message });
    } finally {
      setLoadingGraph(false);
    }
  }, [selectedSprints]);

  // Dismiss error
  const dismissError = useCallback(() => {
    setError(null);
  }, []);

  // Memoized status helper functions
  const getStatusBadgeClass = useCallback((statusCategory) => {
    switch (statusCategory) {
      case 'done': return 'node-badge status-done';
      case 'indeterminate': return 'node-badge status-inprogress';
      default: return 'node-badge status-todo';
    }
  }, []);

  const getStatusColor = useCallback((statusCategory) => {
    switch (statusCategory) {
      case 'done': return '#E3FCEF';
      case 'indeterminate': return '#DEEBFF';
      default: return '#F4F5F7';
    }
  }, []);

  const getStatusBorderColor = useCallback((statusCategory) => {
    switch (statusCategory) {
      case 'done': return '#36B37E';
      case 'indeterminate': return '#0065FF';
      default: return '#DFE1E6';
    }
  }, []);

  // Sprint column colors (rotating palette) - memoized to prevent re-renders
  const sprintColors = useMemo(() => [
    { bg: '#E6F3FF', border: '#0052CC' },
    { bg: '#F3E6FF', border: '#6554C0' },
    { bg: '#E6FFF3', border: '#00875A' },
    { bg: '#FFF3E6', border: '#FF8B00' },
    { bg: '#FFE6E6', border: '#DE350B' },
    { bg: '#E6FFFF', border: '#00A3BF' },
  ], []);

  // Issue type hierarchy order (lower number = earlier in flow)
  const getTypeOrder = useCallback((issueType) => {
    const type = (issueType || '').toLowerCase();
    if (type === 'epic') return 0;
    if (type === 'story' || type === 'task') return 1;
    if (type === 'sub-task' || type === 'subtask') return 2;
    if (type === 'bug') return 3;
    return 4;  // Other types
  }, []);

  // Convert GraphResponse to React Flow nodes and edges with PROJECT SWIMLANES
  const { flowNodes, flowEdges, projectSwimlanes } = useMemo(() => {
    if (!graphData) return { flowNodes: [], flowEdges: [], projectSwimlanes: [] };

    // Filter external nodes if toggle is off
    const filteredNodes = showExternalNodes 
      ? graphData.nodes 
      : graphData.nodes.filter(n => !n.isExternal);

    const filteredNodeKeys = new Set(filteredNodes.map(n => n.key));

    // Filter edges to only include those where both endpoints exist
    const filteredEdges = graphData.edges.filter(e => 
      filteredNodeKeys.has(e.from) && filteredNodeKeys.has(e.to)
    );

    // Layout configuration
    const nodeWidth = 220;
    const nodeHeight = 70;
    const horizontalGap = 100;  // Gap between hierarchy columns
    const verticalGap = 15;     // Gap between nodes in same column
    const swimlaneHeaderHeight = 50;
    const swimlanePadding = 20;
    const columnStartX = 60;    // Starting X for first column (after project label)

    // Group nodes by projectKey → then by issueType hierarchy
    const projectGroups = new Map();  // projectKey -> { epics: [], stories: [], bugs: [], others: [] }
    const externalNodes = [];

    // First pass: group nodes by project and type
    filteredNodes.forEach(node => {
      if (node.isExternal) {
        externalNodes.push(node);
        return;
      }
      
      const projectKey = node.projectKey || 'NO_PROJECT';
      if (!projectGroups.has(projectKey)) {
        projectGroups.set(projectKey, { epics: [], stories: [], bugs: [], others: [] });
      }
      
      const group = projectGroups.get(projectKey);
      const issueType = (node.issueType || '').toLowerCase();
      
      if (issueType === 'epic') {
        group.epics.push(node);
      } else if (issueType === 'story' || issueType === 'task' || issueType === 'sub-task' || issueType === 'subtask') {
        group.stories.push(node);
      } else if (issueType === 'bug') {
        group.bugs.push(node);
      } else {
        group.others.push(node);
      }
    });

    // Also add epics from graphData.epics that might not be in nodes
    graphData.epics?.forEach(epic => {
      const projectKey = epic.epicKey.split('-')[0];  // Extract project key from epic key
      if (!projectGroups.has(projectKey)) {
        projectGroups.set(projectKey, { epics: [], stories: [], bugs: [], others: [] });
      }
      
      // Check if epic already exists as a node
      const existingNode = filteredNodes.find(n => n.key === epic.epicKey);
      if (!existingNode) {
        // Create a synthetic epic node
        const group = projectGroups.get(projectKey);
        const epicNode = {
          key: epic.epicKey,
          summary: epic.epicName,
          issueType: 'Epic',
          statusName: 'Active',
          statusCategory: 'indeterminate',
          projectKey: projectKey,
          sprintIds: [],
          isExternal: false
        };
        group.epics.push(epicNode);
      }
    });

    // Build parent-to-children mapping for hierarchical layout
    // Supports: Epic → Story, Epic → Bug, Story → Bug (via parent-child OR blocking links)
    const epicChildrenMap = new Map(); // epicKey -> { stories: [], bugs: [] }
    const storyChildrenMap = new Map(); // storyKey -> { bugs: [] }
    const storiesWithEpic = new Set();
    const bugsWithParent = new Set(); // Bugs that have either Epic or Story as parent
    const storyToEpicMap = new Map(); // storyKey -> epicKey (to find epic for bug's story)
    
    // First, find parent-child relationships from edges
    filteredEdges.forEach(edge => {
      if (edge.type === 'parent-child') {
        const parentNode = filteredNodes.find(n => n.key === edge.from);
        const childNode = filteredNodes.find(n => n.key === edge.to);
        if (parentNode && childNode) {
          const parentType = (parentNode.issueType || '').toLowerCase();
          const childType = (childNode.issueType || '').toLowerCase();
          
          if (parentType === 'epic') {
            // Epic is parent
            if (!epicChildrenMap.has(edge.from)) {
              epicChildrenMap.set(edge.from, { stories: [], bugs: [] });
            }
            if (childType === 'story' || childType === 'task') {
              epicChildrenMap.get(edge.from).stories.push(childNode);
              storiesWithEpic.add(edge.to);
              storyToEpicMap.set(edge.to, edge.from); // Track which epic this story belongs to
            } else if (childType === 'bug') {
              epicChildrenMap.get(edge.from).bugs.push(childNode);
              bugsWithParent.add(edge.to);
            }
          } else if (parentType === 'story' || parentType === 'task') {
            // Story/Task is parent of Bug
            if (childType === 'bug') {
              if (!storyChildrenMap.has(edge.from)) {
                storyChildrenMap.set(edge.from, { bugs: [] });
              }
              storyChildrenMap.get(edge.from).bugs.push(childNode);
              bugsWithParent.add(edge.to);
            }
          }
        }
      }
    });
    
    // Also find Story→Bug relationships from blocking links (for layout purposes)
    // If a story "is blocked by" a bug, place the bug next to that story
    filteredEdges.forEach(edge => {
      if (edge.type === 'blocks') {
        const fromNode = filteredNodes.find(n => n.key === edge.from);
        const toNode = filteredNodes.find(n => n.key === edge.to);
        if (fromNode && toNode) {
          const fromType = (fromNode.issueType || '').toLowerCase();
          const toType = (toNode.issueType || '').toLowerCase();
          
          // Story "is blocked by" Bug - associate bug with this story for layout
          if ((fromType === 'story' || fromType === 'task') && toType === 'bug') {
            if (!bugsWithParent.has(edge.to)) {
              // Bug doesn't have a parent yet, associate with this story
              if (!storyChildrenMap.has(edge.from)) {
                storyChildrenMap.set(edge.from, { bugs: [] });
              }
              // Check if bug is already in the list
              const existingBugs = storyChildrenMap.get(edge.from).bugs;
              if (!existingBugs.find(b => b.key === edge.to)) {
                storyChildrenMap.get(edge.from).bugs.push(toNode);
                bugsWithParent.add(edge.to);
              }
            }
          }
        }
      }
    });

    // Build swimlanes and positions
    const swimlanes = [];
    const nodePositions = new Map();
    let currentY = 20;  // Starting Y position

    // Get ordered project keys from selection
    const orderedProjectKeys = selectedProjects.filter(pk => projectGroups.has(pk));
    
    // Add any remaining projects not in selection
    projectGroups.forEach((_, pk) => {
      if (!orderedProjectKeys.includes(pk)) {
        orderedProjectKeys.push(pk);
      }
    });

    // Process each project as a horizontal swimlane
    orderedProjectKeys.forEach((projectKey, projectIndex) => {
      const group = projectGroups.get(projectKey);
      if (!group) return;

      const colorScheme = sprintColors[projectIndex % sprintColors.length];
      
      // NEW LAYOUT: Each epic gets its own row with its children
      // Orphan stories/bugs (without epic) go in separate rows
      
      let projectStartY = currentY + swimlaneHeaderHeight + swimlanePadding;
      let maxWidth = 0;
      
      // Process each epic and its children as a "row"
      group.epics.forEach((epic) => {
        const children = epicChildrenMap.get(epic.key) || { stories: [], bugs: [] };
        const rowHeight = Math.max(1, children.stories.length, children.bugs.length) * (nodeHeight + verticalGap);
        
        // Position epic at start of row
        let columnX = columnStartX;
        nodePositions.set(epic.key, {
          x: columnX,
          y: projectStartY,
          projectKey,
          columnType: 'epic'
        });
        columnX += nodeWidth + horizontalGap;
        
        // Position stories in next column, stacked vertically
        // Also collect bugs that are children of these stories
        let storyBugs = [];
        children.stories.forEach((story, idx) => {
          nodePositions.set(story.key, {
            x: columnX,
            y: projectStartY + idx * (nodeHeight + verticalGap),
            projectKey,
            columnType: 'story'
          });
          // Collect bugs that are children of this story
          const storyChildren = storyChildrenMap.get(story.key);
          if (storyChildren) {
            storyBugs = storyBugs.concat(storyChildren.bugs);
          }
        });
        if (children.stories.length > 0) columnX += nodeWidth + horizontalGap;
        
        // Position bugs: combine epic's direct bugs + story's child bugs
        const allBugsInRow = [...children.bugs, ...storyBugs];
        allBugsInRow.forEach((bug, idx) => {
          nodePositions.set(bug.key, {
            x: columnX,
            y: projectStartY + idx * (nodeHeight + verticalGap),
            projectKey,
            columnType: 'bug'
          });
        });
        if (allBugsInRow.length > 0) columnX += nodeWidth + horizontalGap;
        
        // Recalculate row height considering all children
        const actualRowHeight = Math.max(1, children.stories.length, allBugsInRow.length) * (nodeHeight + verticalGap);
        
        maxWidth = Math.max(maxWidth, columnX);
        projectStartY += actualRowHeight + 10; // Gap between epic rows
      });
      
      // Position orphan stories (not under any epic) and their bug children
      const orphanStories = group.stories.filter(s => !storiesWithEpic.has(s.key));
      if (orphanStories.length > 0) {
        let columnX = columnStartX + nodeWidth + horizontalGap; // Skip epic column
        let orphanStoryBugs = [];
        orphanStories.forEach((story, idx) => {
          nodePositions.set(story.key, {
            x: columnX,
            y: projectStartY + idx * (nodeHeight + verticalGap),
            projectKey,
            columnType: 'story'
          });
          // Collect bugs that are children of this orphan story
          const storyChildren = storyChildrenMap.get(story.key);
          if (storyChildren) {
            orphanStoryBugs = orphanStoryBugs.concat(storyChildren.bugs);
          }
        });
        
        // Position bugs that are children of orphan stories
        if (orphanStoryBugs.length > 0) {
          const bugColumnX = columnX + nodeWidth + horizontalGap;
          orphanStoryBugs.forEach((bug, idx) => {
            nodePositions.set(bug.key, {
              x: bugColumnX,
              y: projectStartY + idx * (nodeHeight + verticalGap),
              projectKey,
              columnType: 'bug'
            });
          });
          maxWidth = Math.max(maxWidth, bugColumnX + nodeWidth + horizontalGap);
        } else {
          maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        }
        
        const orphanRowHeight = Math.max(orphanStories.length, orphanStoryBugs.length) * (nodeHeight + verticalGap);
        projectStartY += orphanRowHeight + 10;
      }
      
      // Position orphan bugs (not under any epic or story)
      const orphanBugs = group.bugs.filter(b => !bugsWithParent.has(b.key));
      if (orphanBugs.length > 0) {
        let columnX = columnStartX + 2 * (nodeWidth + horizontalGap); // Skip epic + story columns
        orphanBugs.forEach((bug, idx) => {
          nodePositions.set(bug.key, {
            x: columnX,
            y: projectStartY + idx * (nodeHeight + verticalGap),
            projectKey,
            columnType: 'bug'
          });
        });
        maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        projectStartY += orphanBugs.length * (nodeHeight + verticalGap) + 10;
      }
      
      // Position others
      if (group.others.length > 0) {
        let columnX = columnStartX + 3 * (nodeWidth + horizontalGap);
        group.others.forEach((node, idx) => {
          nodePositions.set(node.key, {
            x: columnX,
            y: projectStartY + idx * (nodeHeight + verticalGap),
            projectKey,
            columnType: 'other'
          });
        });
        maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        projectStartY += group.others.length * (nodeHeight + verticalGap);
      }
      
      const swimlaneHeight = projectStartY - currentY + swimlanePadding;

      swimlanes.push({
        projectKey,
        y: currentY,
        height: swimlaneHeight,
        width: maxWidth + swimlanePadding,
        colorScheme
      });

      currentY += swimlaneHeight + 20;  // Gap between swimlanes
    });

    // Add external nodes in a separate section at the bottom
    if (externalNodes.length > 0 && showExternalNodes) {
      const extColorScheme = { bg: '#F4F5F7', border: '#6B778C' };
      const extSwimHeight = swimlaneHeaderHeight + swimlanePadding * 2 + 
        externalNodes.length * (nodeHeight + verticalGap);
      
      externalNodes.forEach((node, idx) => {
        nodePositions.set(node.key, { 
          x: columnStartX, 
          y: currentY + swimlaneHeaderHeight + swimlanePadding + idx * (nodeHeight + verticalGap),
          projectKey: 'EXTERNAL',
          columnType: 'external'
        });
      });
      
      swimlanes.push({
        projectKey: 'EXTERNAL',
        y: currentY,
        height: extSwimHeight,
        width: nodeWidth + swimlanePadding * 2 + columnStartX,
        colorScheme: extColorScheme
      });
    }

    // Calculate total width for separators
    const maxSwimlaneWidth = Math.max(...swimlanes.map(s => s.width), 800);

    // Create swimlane header nodes and separator nodes (inside React Flow for zoom scaling)
    const swimlaneNodes = [];
    swimlanes.forEach((lane, idx) => {
      // Clickable project link at top-left of swimlane
      const handleProjectClick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (siteUrl && lane.projectKey !== 'EXTERNAL') {
          router.open(`${siteUrl}/browse/${lane.projectKey}`);
        }
      };
      
      swimlaneNodes.push({
        id: `swimlane-header-${lane.projectKey}`,
        type: 'default',
        position: { x: 0, y: lane.y },
        draggable: false,
        selectable: false,
        data: {
          label: lane.projectKey === 'EXTERNAL' ? (
            <span className="swimlane-header-label">🔗 External Dependencies</span>
          ) : (
            <span 
              className="swimlane-header-link"
              onClick={handleProjectClick}
              onMouseDown={(e) => e.stopPropagation()}
            >
              📁 {lane.projectKey}
            </span>
          )
        },
        style: {
          background: 'transparent',
          border: 'none',
          padding: '4px 8px',
          fontSize: '14px',
          fontWeight: 600,
          width: 'auto',
          minWidth: 'auto',
        },
        sourcePosition: 'right',
        targetPosition: 'left',
      });
      
      // Separator line after swimlane (except for last one)
      if (idx < swimlanes.length - 1) {
        const separatorY = lane.y + lane.height + 10;
        swimlaneNodes.push({
          id: `swimlane-separator-${lane.projectKey}`,
          type: 'default',
          position: { x: 0, y: separatorY },
          draggable: false,
          selectable: false,
          data: { label: '' },
          style: {
            background: '#DFE1E6',
            border: 'none',
            borderRadius: 0,
            padding: 0,
            width: maxSwimlaneWidth,
            height: 2,
            minHeight: 2,
          },
          sourcePosition: 'right',
          targetPosition: 'left',
        });
      }
    });

    // Create React Flow nodes with issue type styling
    const getIssueTypeColor = (issueType) => {
      const type = (issueType || '').toLowerCase();
      if (type === 'epic') return { bg: '#6554C0', text: 'white' };
      if (type === 'story') return { bg: '#36B37E', text: 'white' };
      if (type === 'task') return { bg: '#0065FF', text: 'white' };
      if (type === 'bug') return { bg: '#FF5630', text: 'white' };
      return { bg: '#6B778C', text: 'white' };
    };

    // Create a set of nodes that have outgoing edges (to hide source handle for nodes without outgoing edges)
    const nodesWithOutgoingEdges = new Set(filteredEdges.map(e => e.from));

    const nodes = filteredNodes.map(node => {
      const pos = nodePositions.get(node.key) || { x: 0, y: 0, projectKey: null };
      const typeColors = getIssueTypeColor(node.issueType);
      const hasOutgoingEdges = nodesWithOutgoingEdges.has(node.key);

      const handleKeyClick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (siteUrl) {
          router.open(`${siteUrl}/browse/${node.key}`);
        }
      };

      // Build tooltip content - only show non-empty fields
      const tooltipFields = [];
      // For external nodes, show their project/status info
      if (node.isExternal && node.projectKey) tooltipFields.push({ label: 'Project', value: node.projectKey });
      if (node.priority) tooltipFields.push({ label: 'Priority', value: node.priority });
      if (node.assigneeDisplayName) tooltipFields.push({ label: 'Assignee', value: node.assigneeDisplayName });
      if (node.reporterDisplayName) tooltipFields.push({ label: 'Reporter', value: node.reporterDisplayName });
      if (node.dueDate) tooltipFields.push({ label: 'Due Date', value: new Date(node.dueDate).toLocaleDateString() });
      if (node.storyPoints) tooltipFields.push({ label: 'Story Points', value: node.storyPoints });
      if (node.labels && node.labels.length > 0) tooltipFields.push({ label: 'Labels', value: node.labels.join(', ') });
      if (node.components && node.components.length > 0) tooltipFields.push({ label: 'Components', value: node.components.join(', ') });
      if (node.epicKey) {
        const epicInfo = graphData?.epics?.find(e => e.epicKey === node.epicKey);
        tooltipFields.push({ label: 'Epic', value: epicInfo ? `${node.epicKey}: ${epicInfo.epicName}` : node.epicKey });
      }
      if (node.descriptionSnippet) tooltipFields.push({ label: 'Description', value: node.descriptionSnippet });
      // Always show status in tooltip for context
      if (node.statusName) tooltipFields.push({ label: 'Status', value: node.statusName });

      return {
        id: node.key,
        position: { x: pos.x, y: pos.y },
        data: {
          label: (
            <div className="rf-node-content rf-node-hoverable">
              <div className="rf-node-header">
                <span 
                  className="rf-issue-type-badge"
                  style={{ 
                    backgroundColor: typeColors.bg, 
                    color: typeColors.text,
                    padding: '2px 6px',
                    borderRadius: '3px',
                    fontSize: '10px',
                    marginRight: '6px'
                  }}
                >
                  {node.issueType || 'Issue'}
                </span>
                <span 
                  className="rf-node-key"
                  onClick={handleKeyClick}
                  onMouseDown={(e) => e.stopPropagation()}
                  style={{ cursor: 'pointer', color: '#0052CC', textDecoration: 'underline' }}
                >
                  {node.key}
                </span>
                <span className="rf-node-status-inline">{node.statusName}</span>
                {node.riskFlags && node.riskFlags.length > 0 && (
                  <div className="rf-risk-badges">
                    {node.riskFlags.includes('NO_ASSIGNEE') && (
                      <span className="rf-risk-badge no-assignee" title="No assignee">❓</span>
                    )}
                    {node.riskFlags.includes('NO_DUE_DATE') && (
                      <span className="rf-risk-badge no-due-date" title="No due date">📅✗</span>
                    )}
                  </div>
                )}
              </div>
              <div className="rf-node-summary">{node.summary || ''}</div>
              {/* CSS Hover Tooltip - always rendered, shown on hover via CSS */}
              {tooltipFields.length > 0 && (
                <div className="rf-node-tooltip">
                  {tooltipFields.map((field, idx) => (
                    <div key={idx} className="rf-tooltip-row">
                      <span className="rf-tooltip-label">{field.label}:</span>
                      <span className="rf-tooltip-value">{field.value}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ),
          projectKey: pos.projectKey,
        },
        style: (() => {
          const isOverdue = node.riskFlags && node.riskFlags.includes('OVERDUE');
          const isDone = node.statusCategory === 'done';
          let borderStyle = `2px ${node.isExternal ? 'dashed' : 'solid'} ${getStatusBorderColor(node.statusCategory)}`;
          
          if (isOverdue && !isDone) {
            borderStyle = '2px solid #FF5630';
          } else if (isDone) {
            borderStyle = '2px solid #36B37E';
          }
          
          return {
            background: getStatusColor(node.statusCategory),
            border: borderStyle,
            borderRadius: '8px',
            padding: '8px',
            width: nodeWidth,
            fontSize: '11px',
            animation: (isOverdue && !isDone) ? 'overdue-glow 1.5s ease-in-out infinite' : 'none',
          };
        })(),
        sourcePosition: hasOutgoingEdges ? 'right' : undefined,
        targetPosition: 'left',
      };
    });

    // Create React Flow edges with proper labels for blocks/parent-child
    const edges = filteredEdges.map((edge, idx) => {
      const fromPos = nodePositions.get(edge.from);
      const toPos = nodePositions.get(edge.to);
      const isCrossProject = fromPos && toPos && fromPos.projectKey !== toPos.projectKey;
      const isParentChild = edge.type === 'parent-child';
      const isBlocking = edge.type === 'blocks' || edge.type === 'blocked-by';

      // Determine edge styling based on type
      let strokeColor, strokeDash, animated, edgeLabel;
      
      if (isParentChild) {
        // Parent-child edges: subtle gray, not animated, no label
        strokeColor = '#97A0AF';
        strokeDash = 'none';
        animated = false;
        edgeLabel = '';  // No label for parent-child edges
      } else if (isBlocking) {
        // Blocking edges: red, animated, with label
        strokeColor = isCrossProject ? '#6554C0' : '#FF5630';
        strokeDash = isCrossProject ? '5,5' : 'none';
        animated = true;
        // Use the label from the edge data if available, otherwise default to 'blocks'
        edgeLabel = edge.label || 'blocks';
      } else {
        // Other edges
        strokeColor = '#DFE1E6';
        strokeDash = 'none';
        animated = false;
        edgeLabel = edge.label || '';
      }

      return {
        id: `e-${edge.from}-${edge.to}-${edge.type}-${idx}`,
        source: edge.from,
        target: edge.to,
        type: 'smoothstep',
        animated: animated,
        style: { 
          stroke: strokeColor, 
          strokeWidth: isBlocking ? 2 : 1.5,
          strokeDasharray: strokeDash
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: strokeColor,
        },
        label: edgeLabel,
        labelStyle: { 
          fontSize: 9, 
          fill: isBlocking ? '#FF5630' : '#6B778C',
          fontWeight: isBlocking ? 'bold' : 'normal'
        },
        labelBgStyle: { fill: 'white', fillOpacity: 0.9 },
      };
    });

    // Combine swimlane nodes (headers + separators) with issue nodes
    const allNodes = [...swimlaneNodes, ...nodes];

    return { flowNodes: allNodes, flowEdges: edges, projectSwimlanes: swimlanes };
  }, [graphData, siteUrl, showExternalNodes, selectedProjects, getStatusColor, getStatusBorderColor, sprintColors]);

  // React Flow state
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  // Update React Flow state when graphData changes
  useEffect(() => {
    setNodes(flowNodes);
    setEdges(flowEdges);
  }, [flowNodes, flowEdges, setNodes, setEdges]);

  // Calculate total swimlane height for layout
  const totalSwimlaneHeight = useMemo(() => {
    if (!projectSwimlanes.length) return 500;
    const lastSwimlane = projectSwimlanes[projectSwimlanes.length - 1];
    return lastSwimlane ? lastSwimlane.y + lastSwimlane.height + 50 : 500;
  }, [projectSwimlanes]);

  return (
    <div className="sprintflow-app">
      {/* Header */}
      <div className="sprintflow-header">
        <h1>🔄 SprintFlow</h1>
        <p>Visualize issue dependencies across projects and sprints</p>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="error-banner">
          <span className="error-icon">⚠️</span>
          <div className="error-content">
            <p className="error-title">{error.title}</p>
            <p className="error-message">{error.message}</p>
          </div>
          <button className="error-dismiss" onClick={dismissError}>×</button>
        </div>
      )}

      {/* Selection Panel - Simplified: Project(s) → Sprint(s) → Load Flow */}
      <div className="selection-panel">
        <h3 className="selection-title">🎯 Select Scope</h3>
        <div className="selection-row">
          {/* Project Multi-Select Dropdown */}
          <div className="form-group">
            <label>Project(s)</label>
            {loadingProjects ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading projects...
              </div>
            ) : projects.length === 0 ? (
              <div className="info-text">No projects available</div>
            ) : (
              <div className="multi-select-dropdown" ref={projectsDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setProjectsDropdownOpen(!projectsDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedProjects.length === 0 
                      ? 'Select projects...' 
                      : `${selectedProjects.length} project${selectedProjects.length > 1 ? 's' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${projectsDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {projectsDropdownOpen && (
                  <div className="multi-select-options">
                    {projects.map(p => (
                      <label key={p.id} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedProjects.includes(p.key)}
                          onChange={() => handleProjectToggle(p.key)}
                        />
                        <span>{p.name} ({p.key})</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sprint Multi-Select Dropdown */}
          <div className="form-group">
            <label>Sprint(s)</label>
            {loadingSprints ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading sprints...
              </div>
            ) : selectedProjects.length === 0 ? (
              <div className="info-text">Select a project first</div>
            ) : sprints.length === 0 ? (
              <div className="info-text">No sprints found for selected projects</div>
            ) : (
              <div className="multi-select-dropdown" ref={sprintsDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setSprintsDropdownOpen(!sprintsDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedSprints.length === 0 
                      ? 'Select sprints...' 
                      : `${selectedSprints.length} sprint${selectedSprints.length > 1 ? 's' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${sprintsDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {sprintsDropdownOpen && (
                  <div className="multi-select-options">
                    {sprints.map(s => (
                      <label key={s.sprintId} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedSprints.includes(s.sprintId)}
                          onChange={() => handleSprintToggle(s.sprintId)}
                        />
                        <span>
                          {s.state === 'active' ? '🟢 ' : s.state === 'future' ? '🔵 ' : '⚪ '}
                          {s.label}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* External Dependencies Toggle */}
          <div className="form-group toggle-group compact">
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={showExternalNodes}
                onChange={(e) => setShowExternalNodes(e.target.checked)}
              />
              <span className="toggle-text">External Dependencies</span>
            </label>
          </div>

          {/* Load Flow Button */}
          <div className="form-group action-group compact">
            <button
              className="btn btn-primary btn-compact"
              onClick={handleLoadFlow}
              disabled={selectedSprints.length === 0 || loadingGraph}
            >
              {loadingGraph ? (
                <>
                  <span className="loading-spinner"></span>
                  Loading...
                </>
              ) : (
                <>🚀 Load Flow</>
              )}
            </button>
          </div>

          {/* Compact Legend - Right side - always visible */}
          <div className="compact-legend">
            <div className="legend-group">
              <span className="legend-label">Status:</span>
              <div className="legend-chip todo">To Do</div>
              <div className="legend-chip inprogress">In Progress</div>
              <div className="legend-chip done">Done</div>
              <div className="legend-chip external">External</div>
              <div className="legend-chip overdue">Overdue</div>
            </div>
            <div className="legend-group">
              <span className="legend-label">Links:</span>
              <span className="legend-link blocks">→ Blocks</span>
              <span className="legend-link child">→ Child</span>
              <span className="legend-link external">--- External</span>
              <span className="legend-label" style={{marginLeft: '8px'}}>Flags:</span>
              <span className="legend-flag" title="No assignee">❓ No assignee</span>
              <span className="legend-flag" title="No due date">📅✗ No due date</span>
            </div>
          </div>

        </div>

        {/* Selection Summary */}
        {(selectedProjects.length > 0 || selectedSprints.length > 0) && (
          <div className="selection-summary">
            <span className="summary-label">Selected:</span>
            <span className="summary-stats">
              • {selectedProjects.length} project{selectedProjects.length !== 1 ? 's' : ''}
              • {selectedSprints.length} sprint{selectedSprints.length !== 1 ? 's' : ''}
            </span>
            {graphData && (
              <>
                <span className="summary-label" style={{ marginLeft: '12px' }}>Retrieved:</span>
                <span className="summary-stats">
                  • {graphData.nodes.filter(n => !n.isExternal).length} issues
                  • {graphData.nodes.filter(n => n.isExternal).length} external
                  • {graphData.edges.filter(e => e.type === 'blocks').length} blocking
                  • {projectSwimlanes.filter(s => s.projectKey !== 'EXTERNAL').length} swimlanes
                </span>
              </>
            )}
            {/* Refresh Button */}
            <button
              className="btn-refresh"
              onClick={handleLoadFlow}
              disabled={selectedSprints.length === 0 || loadingGraph}
              title="Refresh data while keeping selections"
            >
              {loadingGraph ? '⏳' : '🔄'} Refresh
            </button>
          </div>
        )}
      </div>

      {/* Graph Container */}
      <div className="graph-container">
        {loadingGraph ? (
          <div className="graph-placeholder">
            <span className="loading-spinner" style={{ width: 32, height: 32 }}></span>
            <p>Building dependency graph...</p>
          </div>
        ) : graphData ? (
          <>
            {/* Max Nodes Warning */}
            {graphData.nodes.length > 500 && (
              <div className="max-nodes-warning">
                <span className="warning-icon">⚠️</span>
                <div className="warning-content">
                  <p className="warning-title">Large Graph Warning</p>
                  <p>This graph contains {graphData.nodes.length} nodes. Performance may be degraded. Consider selecting fewer sprints or filtering by project.</p>
                </div>
              </div>
            )}

            {/* Cycle Warning */}
            {graphData.cycleDetected && (
              <div className="cycle-warning">
                <p className="warning-title">⚠️ Circular Dependencies Detected</p>
                <p>The following issues form blocking cycles that can never be resolved:</p>
                <ul className="cycle-list">
                  {graphData.cycles?.slice(0, 3).map((cycle, idx) => (
                    <li key={idx}>{cycle.join(' → ')}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* React Flow Graph with Swimlane Headers and Separators */}
            <div className="reactflow-wrapper">
              <ReactFlow
                nodes={nodes}
                edges={edges}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                fitView
                fitViewOptions={{ padding: 0.2 }}
                minZoom={0.1}
                maxZoom={2}
                attributionPosition="bottom-left"
                style={{ height: totalSwimlaneHeight }}
              >
                <Controls />
                <Background color="#DFE1E6" gap={16} />
              </ReactFlow>
            </div>
          </>
        ) : (
          <div className="graph-placeholder">
            <div className="placeholder-icon">📊</div>
            <p>Select projects and sprints above, then click "Load Flow" to visualize dependencies.</p>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
