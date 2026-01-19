import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { invoke, view, router } from '@forge/bridge';
import ReactFlow, {
  Controls,
  Background,
  MarkerType,
  useNodesState,
  useEdgesState,
  ReactFlowProvider,
  useReactFlow,
  BaseEdge,
  getSmoothStepPath,
  getBezierPath,
  EdgeLabelRenderer,
} from 'reactflow';
import 'reactflow/dist/style.css';
import './App.css';

// Custom edge component with label positioned near the source node
function BlockingEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  markerEnd,
  label,
  labelStyle = {},
  labelBgStyle = {},
  data,
}) {
  // Use curved path (Bezier) instead of smooth step for better separation of multiple edges
  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  // For multiple edges from same node, vary the label position
  // Use hash of edge ID to create consistent but varied positioning
  const edgeIdHash = id.split('-').map(c => c.charCodeAt(0)).reduce((a, b) => a + b, 0);
  const positionVariation = (edgeIdHash % 3); // 3 different positions (0, 1, 2)
  
  // Position label at different percentages along the edge (40%, 50%, 60%) based on edge index
  const labelPercent = 0.40 + (positionVariation * 0.10);
  const labelPositionX = sourceX + (targetX - sourceX) * labelPercent;
  const labelPositionY = sourceY + (targetY - sourceY) * labelPercent;
  
  // Offset label perpendicular to the edge to avoid overlaps
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const edgeLength = Math.sqrt(dx * dx + dy * dy);
  
  // Perpendicular offset direction
  const perpX = -dy / edgeLength;
  const perpY = dx / edgeLength;
  
  // Apply offset based on edge variation (spread them up and down)
  const offsetAmount = (positionVariation - 1) * 15; // -15, 0, +15 pixels
  const offsetLabelX = labelPositionX + perpX * offsetAmount;
  const offsetLabelY = labelPositionY + perpY * offsetAmount;

  return (
    <>
      <BaseEdge 
        id={id}
        path={edgePath} 
        markerEnd={markerEnd} 
        style={{
          ...style,
          animation: 'dashdraw 0.5s linear infinite',
        }} 
      />
      {label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${offsetLabelX}px,${offsetLabelY}px)`,
              background: labelBgStyle.fill || 'white',
              padding: '3px 8px',
              borderRadius: 4,
              fontSize: labelStyle.fontSize || 11,
              fontWeight: labelStyle.fontWeight || '600',
              color: labelStyle.fill || '#FF5630',
              pointerEvents: 'none',
              whiteSpace: 'nowrap',
              boxShadow: '0 2px 4px rgba(0,0,0,0.25)',
              zIndex: 1000,
              border: '1px solid #FFB3A1',
            }}
            className="nodrag nopan"
            title={label}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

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

// Custom edge types for ReactFlow - defined outside component to prevent re-renders
const edgeTypes = {
  blocking: BlockingEdge,
};

// Component to auto-fit view when nodes change significantly
function FitViewOnChange({ nodes }) {
  const { fitView } = useReactFlow();
  const prevNodesRef = useRef(null);
  
  useEffect(() => {
    // Serialize node positions for comparison
    const currentPositions = nodes.map(n => `${n.id}:${n.position?.x}:${n.position?.y}`).sort().join('|');
    
    // Trigger fitView when positions change
    if (prevNodesRef.current !== currentPositions) {
      console.log('FitViewOnChange: Nodes changed, triggering fitView. Nodes count:', nodes.length);
      // Small delay to allow layout to settle
      const timer = setTimeout(() => {
        fitView({ padding: 0.2, duration: 300, includeHiddenNodes: false });
      }, 150);
      prevNodesRef.current = currentPositions;
      return () => clearTimeout(timer);
    }
  }, [nodes, fitView]);
  
  return null;
}

function App() {
  // ========== Selection State (Simplified - no Sprint Sets) ==========
  const [projects, setProjects] = useState([]);
  const [sprints, setSprints] = useState([]);  // MultiProjectSprintOption[]
  const [fixVersions, setFixVersions] = useState([]);  // FixVersionOption[]
  
  // Multi-select for projects, fix versions, and sprints
  const [selectedProjects, setSelectedProjects] = useState([]);  // string[] of project keys
  const [selectedFixVersions, setSelectedFixVersions] = useState([]);  // string[] of fix version IDs
  const [selectedSprints, setSelectedSprints] = useState([]);    // number[] of sprint IDs
  
  // Type and Status filters (unified)
  const [selectedTypes, setSelectedTypes] = useState([]);  // string[] of issue type names (Epic, Story, Bug, etc.)
  const [selectedStatuses, setSelectedStatuses] = useState([]);  // string[] of status names
  
  // Available options - fetched dynamically from Jira
  const [typeOptions, setTypeOptions] = useState([]);  // Available issue types
  const [statusOptions, setStatusOptions] = useState([]);  // Available statuses
  
  // UI state
  const [graphData, setGraphData] = useState(null);
  const [siteUrl, setSiteUrl] = useState('');
  const [showExternalNodes, setShowExternalNodes] = useState(false);
  const [isProjectPage, setIsProjectPage] = useState(false);  // true if on project page, false if global page
  const [currentProjectKey, setCurrentProjectKey] = useState(null);  // current project key for project page
  const [flowLoaded, setFlowLoaded] = useState(false);  // Track if flow has been loaded at least once (for button text)
  const [showOverdueIssuesOnly, setShowOverdueIssuesOnly] = useState(false);  // Filter to show only overdue issues (stories and bugs)
  
  // Dropdown open states for multi-select
  const [fixVersionsDropdownOpen, setFixVersionsDropdownOpen] = useState(false);
  const [projectsDropdownOpen, setProjectsDropdownOpen] = useState(false);
  const [sprintsDropdownOpen, setSprintsDropdownOpen] = useState(false);
  const [typeDropdownOpen, setTypeDropdownOpen] = useState(false);
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [epicStatusDropdownOpen, setEpicStatusDropdownOpen] = useState(false);
  const [storyStatusDropdownOpen, setStoryStatusDropdownOpen] = useState(false);
  const [bugStatusDropdownOpen, setBugStatusDropdownOpen] = useState(false);
  
  // Refs for click-outside detection
  const fixVersionsDropdownRef = useRef(null);
  const projectsDropdownRef = useRef(null);
  const sprintsDropdownRef = useRef(null);
  const typeDropdownRef = useRef(null);
  const statusDropdownRef = useRef(null);
  const epicStatusDropdownRef = useRef(null);
  const storyStatusDropdownRef = useRef(null);
  const bugStatusDropdownRef = useRef(null);
  
  // Loading states
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingFixVersions, setLoadingFixVersions] = useState(true);
  const [loadingSprints, setLoadingSprints] = useState(false);
  const [loadingStatuses, setLoadingStatuses] = useState(false);
  const [loadingGraph, setLoadingGraph] = useState(false);
  
  // Auto-load tracking for ProjectPage
  const [autoLoadTriggered, setAutoLoadTriggered] = useState(false);
  
  // ========== "More Filters" State ==========
  const [availableFields, setAvailableFields] = useState([]);  // Available fields for filtering
  const [additionalFilters, setAdditionalFilters] = useState([]);  // Active additional filters: { fieldId, fieldName, operator, value }
  const [moreFiltersDropdownOpen, setMoreFiltersDropdownOpen] = useState(false);
  const [selectedFieldForFilter, setSelectedFieldForFilter] = useState(null);  // Field being configured
  const [fieldValuesCache, setFieldValuesCache] = useState({});  // Cache of field values: { fieldId: values[] }
  const [loadingFieldValues, setLoadingFieldValues] = useState(false);
  const moreFiltersDropdownRef = useRef(null);
  
  // ========== Saved Configuration State ==========
  const [savedConfigNames, setSavedConfigNames] = useState([]);  // List of saved config names
  const [defaultConfigName, setDefaultConfigName] = useState(null);  // Name of the default config
  const [saveConfigModalOpen, setSaveConfigModalOpen] = useState(false);
  const [loadConfigDropdownOpen, setLoadConfigDropdownOpen] = useState(false);
  const [newConfigName, setNewConfigName] = useState('');
  const [saveAsDefault, setSaveAsDefault] = useState(false);  // Checkbox state for "Save as default"
  const [defaultConfigLoaded, setDefaultConfigLoaded] = useState(false);  // Track if default config was auto-loaded
  const loadConfigDropdownRef = useRef(null);
  
  // Error state
  const [error, setError] = useState(null);

  // ========== Sprint metadata map for visualization ==========
  const [sprintMetadata, setSprintMetadata] = useState(new Map());

  // Get site URL and page context on mount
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
        
        // Detect if we're on a project page vs global page
        // Project page context has extension.project.key
        const moduleKey = context?.extension?.type || context?.moduleKey || '';
        const projectKey = context?.extension?.project?.key || null;
        
        console.log('Module type:', moduleKey, 'Project key:', projectKey);
        
        if (projectKey) {
          setIsProjectPage(true);
          setCurrentProjectKey(projectKey);
          console.log('Detected ProjectPage for project:', projectKey);
        } else {
          setIsProjectPage(false);
          console.log('Detected GlobalPage');
        }
      } catch (err) {
        console.warn('Could not get context, using fallback URL', err);
        setSiteUrl(window.location.origin);
        setIsProjectPage(false);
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

  // Auto-select project on ProjectPage when projects are loaded
  useEffect(() => {
    if (isProjectPage && currentProjectKey && projects.length > 0 && !autoLoadTriggered) {
      // Check if the current project exists in the projects list
      const projectExists = projects.some(p => p.key === currentProjectKey);
      if (projectExists) {
        console.log('ProjectPage: Auto-selecting project:', currentProjectKey);
        setSelectedProjects([currentProjectKey]);
      } else {
        console.warn('ProjectPage: Current project not found in projects list:', currentProjectKey);
      }
    }
  }, [isProjectPage, currentProjectKey, projects, autoLoadTriggered]);

  // Load fix versions on mount
  useEffect(() => {
    async function fetchFixVersions() {
      setLoadingFixVersions(true);
      try {
        const result = await invoke('getFixVersions');
        if (result.success) {
          setFixVersions(result.data || []);
        } else {
          console.warn('Failed to load fix versions:', result.error);
        }
      } catch (err) {
        console.warn('Failed to load fix versions:', err.message);
      } finally {
        setLoadingFixVersions(false);
      }
    }
    fetchFixVersions();
  }, []);

  // Click-outside handler to close dropdowns
  useEffect(() => {
    function handleClickOutside(event) {
      // Helper function to check if click is outside a dropdown
      const isClickOutside = (ref) => {
        if (!ref.current) return true;
        // Check if event target is the ref element itself or any of its children
        const isInside = ref.current.contains(event.target);
        return !isInside;
      };

      if (isClickOutside(fixVersionsDropdownRef)) {
        setFixVersionsDropdownOpen(false);
      }
      if (isClickOutside(projectsDropdownRef)) {
        setProjectsDropdownOpen(false);
      }
      if (isClickOutside(sprintsDropdownRef)) {
        setSprintsDropdownOpen(false);
      }
      if (isClickOutside(epicStatusDropdownRef)) {
        setEpicStatusDropdownOpen(false);
      }
      if (isClickOutside(storyStatusDropdownRef)) {
        setStoryStatusDropdownOpen(false);
      }
      if (isClickOutside(bugStatusDropdownRef)) {
        setBugStatusDropdownOpen(false);
      }
      if (isClickOutside(moreFiltersDropdownRef)) {
        setMoreFiltersDropdownOpen(false);
        setSelectedFieldForFilter(null);
      }
      if (isClickOutside(loadConfigDropdownRef)) {
        setLoadConfigDropdownOpen(false);
      }
    }
    
    // Use both mousedown and click events to catch all types of interactions
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('click', handleClickOutside);
    
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('click', handleClickOutside);
    };
  }, []);

  // Load available fields for "More Filters" on mount
  useEffect(() => {
    async function fetchAvailableFields() {
      try {
        const result = await invoke('getAvailableFields');
        if (result.success) {
          setAvailableFields(result.data || []);
        } else {
          console.warn('Failed to load available fields:', result.error);
        }
      } catch (err) {
        console.warn('Failed to load available fields:', err.message);
      }
    }
    fetchAvailableFields();
  }, []);

  // Load saved config names on mount and auto-load default config
  useEffect(() => {
    async function fetchSavedConfigsAndLoadDefault() {
      try {
        const result = await invoke('listSavedConfigs');
        if (result.success && result.data) {
          setSavedConfigNames(result.data.configs || []);
          setDefaultConfigName(result.data.defaultConfig || null);
          
          // Auto-load default config if exists and not on ProjectPage (ProjectPage has its own auto-load)
          if (result.data.defaultConfig && !isProjectPage) {
            console.log('Auto-loading default config:', result.data.defaultConfig);
            const configResult = await invoke('loadUserConfig', { configName: result.data.defaultConfig });
            if (configResult.success && configResult.data) {
              const config = configResult.data;
              // Note: Do NOT auto-load selectedProjects - user should always start fresh
              // setSelectedProjects(config.selectedProjects || []);
              // Note: selectedSprints will be set after sprints are fetched
              // Store them temporarily to apply after sprints load
              if (config.selectedSprints?.length > 0) {
                window._pendingDefaultSprints = config.selectedSprints;
              }
              setSelectedTypes(config.selectedTypes || []);
              setSelectedStatuses(config.selectedStatuses || []);
              setAdditionalFilters(config.additionalFilters || []);
              setDefaultConfigLoaded(true);
            }
          }
        }
      } catch (err) {
        console.warn('Failed to load saved configs:', err.message);
      }
    }
    fetchSavedConfigsAndLoadDefault();
  }, [isProjectPage]);

  // Load sprints when selected fix versions OR projects change
  useEffect(() => {
    // Clear if neither is selected
    if (selectedFixVersions.length === 0 && selectedProjects.length === 0) {
      setSprints([]);
      setSelectedSprints([]);
      return;
    }

    async function fetchSprints() {
      setLoadingSprints(true);
      setError(null);
      
      try {
        let result;
        
        // Prioritize fix versions if selected, otherwise use projects
        if (selectedFixVersions.length > 0) {
          result = await invoke('getSprintsForFixVersions', { fixVersionIds: selectedFixVersions });
        } else {
          result = await invoke('getSprintsForProjects', { projectKeys: selectedProjects });
        }
        
        if (result.success) {
          const newSprints = result.data || [];
          setSprints(newSprints);
          
          // Check if we have pending default sprints to apply
          const pendingDefaultSprints = window._pendingDefaultSprints;
          
          // Preserve existing selections that are still valid
          const newSprintIds = new Set(newSprints.map(s => s.sprintId));
          setSelectedSprints(prev => {
            // If we have pending default sprints from auto-loaded config, apply them
            if (pendingDefaultSprints && pendingDefaultSprints.length > 0) {
              const validDefaultSprints = pendingDefaultSprints.filter(id => newSprintIds.has(id));
              window._pendingDefaultSprints = null; // Clear after applying
              if (validDefaultSprints.length > 0) {
                return validDefaultSprints;
              }
            }
            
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
    fetchSprints();
  }, [selectedFixVersions, selectedProjects]);

  // Fetch workflow statuses when projects or fix versions change
  useEffect(() => {
    // Clear statuses if nothing selected
    if (selectedFixVersions.length === 0 && selectedProjects.length === 0) {
      setTypeOptions([]);
      setStatusOptions([]);
      setSelectedTypes([]);
      setSelectedStatuses([]);
      return;
    }

    async function fetchStatuses() {
      setLoadingStatuses(true);
      try {
        // Get project keys - either from selected projects or from fix versions
        let projectKeys = selectedProjects;
        
        // If fix versions are selected, we need to get the project keys from fix versions
        if (selectedFixVersions.length > 0 && selectedProjects.length === 0) {
          const selectedVersions = fixVersions.filter(v => selectedFixVersions.includes(v.id));
          projectKeys = [...new Set(selectedVersions.map(v => v.projectKey))];
        }

        if (projectKeys.length === 0) {
          setLoadingStatuses(false);
          return;
        }

        const result = await invoke('getStatusesForProjects', { projectKeys });
        
        if (result.success && result.data) {
          // Extract unique types and statuses from the result
          setTypeOptions(result.data.types || []);
          setStatusOptions(result.data.statuses || []);
          
          // Clear selections that are no longer valid
          setSelectedTypes(prev => prev.filter(t => (result.data.types || []).includes(t)));
          setSelectedStatuses(prev => prev.filter(s => (result.data.statuses || []).includes(s)));
        } else {
          console.warn('Failed to load types and statuses:', result.error);
        }
      } catch (err) {
        console.warn('Failed to load types and statuses:', err.message);
      } finally {
        setLoadingStatuses(false);
      }
    }
    fetchStatuses();
  }, [selectedFixVersions, selectedProjects, fixVersions]);

  // Handle fix version checkbox toggle
  const handleFixVersionToggle = useCallback((versionId) => {
    setSelectedFixVersions(prev => {
      if (prev.includes(versionId)) {
        return prev.filter(id => id !== versionId);
      } else {
        return [...prev, versionId];
      }
    });
    // Clear projects when fix versions are selected (mutual exclusivity)
    // Comment out the next line if you want to allow both
    // setSelectedProjects([]);
  }, []);

  // Handle project checkbox toggle
  const handleProjectToggle = useCallback((projectKey) => {
    setSelectedProjects(prev => {
      if (prev.includes(projectKey)) {
        return prev.filter(k => k !== projectKey);
      } else {
        return [...prev, projectKey];
      }
    });
    // Clear fix versions when projects are selected (mutual exclusivity)
    // Comment out the next line if you want to allow both
    // setSelectedFixVersions([]);
  }, []);

  // Handle type checkbox toggle
  const handleTypeToggle = useCallback((type) => {
    setSelectedTypes(prev => {
      if (prev.includes(type)) {
        return prev.filter(t => t !== type);
      } else {
        return [...prev, type];
      }
    });
    // Close dropdown after selection
    setTypeDropdownOpen(false);
  }, []);

  // Handle status checkbox toggle
  const handleStatusToggle = useCallback((status) => {
    setSelectedStatuses(prev => {
      if (prev.includes(status)) {
        return prev.filter(s => s !== status);
      } else {
        return [...prev, status];
      }
    });
    // Close dropdown after selection
    setStatusDropdownOpen(false);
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

  // ========== "More Filters" Handlers ==========
  
  // Fetch values for a field (for dropdowns)
  const fetchFieldValues = useCallback(async (fieldId) => {
    if (fieldValuesCache[fieldId]) return; // Already cached
    
    setLoadingFieldValues(true);
    try {
      const result = await invoke('getFieldValues', { 
        fieldId, 
        projectKeys: selectedProjects 
      });
      if (result.success) {
        setFieldValuesCache(prev => ({ ...prev, [fieldId]: result.data || [] }));
      }
    } catch (err) {
      console.warn('Failed to fetch field values:', err.message);
    } finally {
      setLoadingFieldValues(false);
    }
  }, [fieldValuesCache, selectedProjects]);
  
  // Add a new filter
  const handleAddFilter = useCallback((field) => {
    setSelectedFieldForFilter(field);
    // Keep dropdown open so user can enter value, but it will close when they confirm
    // Pre-fetch values for select/multi-select fields
    if (field.type === 'select' || field.type === 'multi-select') {
      fetchFieldValues(field.id);
    }
  }, [fetchFieldValues]);
  
  // Confirm adding a filter with value
  const handleConfirmFilter = useCallback((fieldId, fieldName, operator, value) => {
    if (!value.trim()) return;
    
    setAdditionalFilters(prev => [
      ...prev,
      { fieldId, fieldName, operator, value: value.trim() }
    ]);
    setSelectedFieldForFilter(null);
    setMoreFiltersDropdownOpen(false);
  }, []);
  
  // Remove a filter
  const handleRemoveFilter = useCallback((index) => {
    setAdditionalFilters(prev => prev.filter((_, i) => i !== index));
  }, []);

  // ========== Save/Load Configuration Handlers ==========
  
  const handleSaveConfig = useCallback(async (configName, setAsDefaultFlag) => {
    const config = {
      selectedProjects,
      selectedSprints,
      selectedTypes,
      selectedStatuses,
      additionalFilters
    };
    
    try {
      const result = await invoke('saveUserConfig', { 
        config, 
        configName: configName || undefined,
        setAsDefault: setAsDefaultFlag || false
      });
      if (result.success) {
        // Refresh config list
        const listResult = await invoke('listSavedConfigs');
        if (listResult.success && listResult.data) {
          setSavedConfigNames(listResult.data.configs || []);
          setDefaultConfigName(listResult.data.defaultConfig || null);
        }
        setSaveConfigModalOpen(false);
        setNewConfigName('');
        setSaveAsDefault(false);
      } else {
        setError({ title: 'Failed to save config', message: result.error });
      }
    } catch (err) {
      setError({ title: 'Failed to save config', message: err.message });
    }
  }, [selectedProjects, selectedSprints, selectedTypes, selectedStatuses, additionalFilters]);
  
  const handleLoadConfig = useCallback(async (configName) => {
    try {
      const result = await invoke('loadUserConfig', { configName: configName || undefined });
      if (result.success && result.data) {
        const config = result.data;
        setSelectedProjects(config.selectedProjects || []);
        setSelectedSprints(config.selectedSprints || []);
        setSelectedTypes(config.selectedTypes || []);
        setSelectedStatuses(config.selectedStatuses || []);
        setAdditionalFilters(config.additionalFilters || []);
        setLoadConfigDropdownOpen(false);
      }
    } catch (err) {
      setError({ title: 'Failed to load config', message: err.message });
    }
  }, []);
  
  const handleDeleteConfig = useCallback(async (configName) => {
    try {
      const result = await invoke('deleteUserConfig', { configName });
      if (result.success) {
        setSavedConfigNames(prev => prev.filter(n => n !== configName));
      }
    } catch (err) {
      console.warn('Failed to delete config:', err.message);
    }
  }, []);

  // Load graph data
  const handleLoadFlow = useCallback(async () => {
    // Data retrieval logic: Use filters selected in Projects, Type, Status, More Filters
    // All filters are now optional
    
    if (selectedProjects.length === 0) {
      setError({ title: 'No projects selected', message: 'Please select at least one project to visualize.' });
      return;
    }

    setLoadingGraph(true);
    setError(null);
    setGraphData(null);

    try {
      // Build additional filters for backend
      const filtersForBackend = additionalFilters.map(f => ({
        fieldId: f.fieldId,
        operator: f.operator,
        value: f.value
      }));
      
      // Prepare request payload - prefer sprints if selected, otherwise use projects
      const requestPayload = {
        // Type and Status filters are optional (only include if selected)
        ...(selectedTypes.length > 0 && { types: selectedTypes }),
        ...(selectedStatuses.length > 0 && { statuses: selectedStatuses }),
        // Additional filters from More Filters dropdown
        additionalFilters: filtersForBackend.length > 0 ? filtersForBackend : undefined
      };
      
      if (selectedSprints.length > 0) {
        // Use sprints if available (selected via More Filters or saved config)
        requestPayload.sprintIds = selectedSprints;
        console.log('Loading flow with', selectedSprints.length, 'sprints, types:', selectedTypes.join(','), ', statuses:', selectedStatuses.join(','));
      } else {
        // No sprints selected - use projects directly
        requestPayload.projectKeys = selectedProjects;
        console.log('Loading flow with', selectedProjects.length, 'projects, types:', selectedTypes.join(','), ', statuses:', selectedStatuses.join(','));
      }
      
      const result = await invoke('getSprintGraph', requestPayload);
      if (result.success) {
        setGraphData(result.data);
        setFlowLoaded(true);  // Mark that flow has been loaded at least once
      } else {
        setError({ title: 'Failed to load dependency graph', message: result.error });
      }
    } catch (err) {
      setError({ title: 'Failed to load dependency graph', message: err.message });
    } finally {
      setLoadingGraph(false);
    }
  }, [selectedProjects, selectedTypes, selectedStatuses, selectedSprints, additionalFilters]);

  // Dismiss error
  const dismissError = useCallback(() => {
    setError(null);
  }, []);

  // Dynamic auto-refresh: Automatically load/refresh flow when filter criteria change
  // This provides a seamless experience without needing to click "Load Flow" button
  const lastLoadParamsRef = useRef(null);
  
  // Click-away listener to close dropdowns
  useEffect(() => {
    const handleClickAway = (event) => {
      if (typeDropdownRef.current && !typeDropdownRef.current.contains(event.target)) {
        setTypeDropdownOpen(false);
      }
      if (statusDropdownRef.current && !statusDropdownRef.current.contains(event.target)) {
        setStatusDropdownOpen(false);
      }
    };
    
    document.addEventListener('mousedown', handleClickAway);
    return () => document.removeEventListener('mousedown', handleClickAway);
  }, []);
  
  useEffect(() => {
    // Don't auto-load while statuses are still loading
    if (loadingStatuses || loadingProjects) {
      return;
    }
    
    // Requirement: at least one project (other filters are optional)
    if (selectedProjects.length === 0) {
      return;
    }
    
    // Create a fingerprint of current filter state (including optional type/status filters)
    const currentParams = JSON.stringify({
      projects: [...selectedProjects].sort(),
      types: [...selectedTypes].sort(),
      statuses: [...selectedStatuses].sort(),
      sprints: [...selectedSprints].sort(),
      additionalFilters: additionalFilters
    });
    
    // Only reload if params actually changed (avoid infinite loops)
    if (lastLoadParamsRef.current === currentParams) {
      return;
    }
    
    // Skip the very first auto-load if we're still initializing
    if (lastLoadParamsRef.current === null && !autoLoadTriggered) {
      // First time - mark as triggered and do initial load
      console.log('Dynamic auto-refresh: Initial load with', selectedProjects.length, 'projects,', selectedTypes.length, 'types,', selectedStatuses.length, 'statuses');
      lastLoadParamsRef.current = currentParams;
      setAutoLoadTriggered(true);
      handleLoadFlow();
      return;
    }
    
    // Params changed - refresh the flow
    console.log('Dynamic auto-refresh: Filter criteria changed, refreshing flow');
    lastLoadParamsRef.current = currentParams;
    handleLoadFlow();
    
  }, [selectedProjects, selectedTypes, selectedStatuses, selectedSprints, additionalFilters, loadingStatuses, loadingProjects, autoLoadTriggered, handleLoadFlow]);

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
    let filteredNodes = showExternalNodes 
      ? graphData.nodes 
      : graphData.nodes.filter(n => !n.isExternal);

    // ===== SMART PARENT PRESERVATION FILTER LOGIC =====
    // 
    // Core Principle: NO CHILD SHOULD BE ORPHAN - backward parent compatibility always applies
    // 
    // Hierarchy: Epic → Story → Bug (Story is treated as parent of Bug even without explicit link)
    // 
    // Rules:
    // 1. If a Bug is visible, its parent Story (if any) AND parent Epic (if any) MUST be visible
    // 2. If a Story is visible, its parent Epic (if any) MUST be visible
    // 3. Filter matching:
    //    - Empty filter = all items of that type pass
    //    - Non-empty filter = only matching items pass, BUT parents are still added for visible children
    // 
    // Algorithm:
    // 1. First, identify all parent-child relationships BEFORE filtering
    // 2. Apply status filters to determine which items "match" their respective filters
    // 3. For items that match: make them visible AND cascade up to make all parents visible

    // Helper to check issue type
    const getIssueTypeCategory = (node) => {
      const issueType = (node.issueType || '').toLowerCase();
      if (issueType === 'epic') return 'epic';
      if (issueType === 'story' || issueType === 'task' || issueType === 'sub-task' || issueType === 'subtask') return 'story';
      if (issueType === 'bug') return 'bug';
      return 'other';
    };

    // Build node lookup maps for quick access
    const nodeByKey = new Map(); // key -> node
    filteredNodes.forEach(node => nodeByKey.set(node.key, node));

    // ===== Step 1: Build ALL parent-child relationships BEFORE filtering =====
    // This includes relationships from:
    // - node.epicKey field (Story/Bug -> Epic)
    // - parent-child edges (Epic -> Story, Story -> Bug)
    // - blocking links (Story "is blocked by" Bug - treat as parent-child for hierarchy)
    
    const nodeToEpicMap = new Map();    // nodeKey -> epicKey (for Stories and Bugs)
    const bugToStoryMap = new Map();    // bugKey -> storyKey (Bug -> parent Story)
    const storyToEpicMap = new Map();   // storyKey -> epicKey
    
    // First, populate from node.epicKey field
    filteredNodes.forEach(node => {
      if (node.epicKey) {
        nodeToEpicMap.set(node.key, node.epicKey);
        if (getIssueTypeCategory(node) === 'story') {
          storyToEpicMap.set(node.key, node.epicKey);
        }
      }
    });
    
    // Next, build relationships from edges (including graphData.edges before filtering)
    // We use graphData.edges here to capture ALL relationships, not just filtered ones
    graphData.edges.forEach(edge => {
      const parentNode = nodeByKey.get(edge.from);
      const childNode = nodeByKey.get(edge.to);
      
      if (!parentNode || !childNode) return;
      
      const parentType = getIssueTypeCategory(parentNode);
      const childType = getIssueTypeCategory(childNode);
      
      if (edge.type === 'parent-child') {
        if (parentType === 'epic') {
          // Epic -> Story or Epic -> Bug
          if (!nodeToEpicMap.has(edge.to)) {
            nodeToEpicMap.set(edge.to, edge.from);
          }
          if (childType === 'story') {
            storyToEpicMap.set(edge.to, edge.from);
          }
        } else if (parentType === 'story' && childType === 'bug') {
          // Story -> Bug (explicit parent-child)
          if (!bugToStoryMap.has(edge.to)) {
            bugToStoryMap.set(edge.to, edge.from);
          }
          // Also propagate epic from story to bug if story has an epic
          if (storyToEpicMap.has(edge.from) && !nodeToEpicMap.has(edge.to)) {
            nodeToEpicMap.set(edge.to, storyToEpicMap.get(edge.from));
          }
        }
      } else if (edge.type === 'blocks') {
        // Story "is blocked by" Bug - treat Bug as child of Story for layout
        // (edge.from is blocker, edge.to is blocked)
        // If a Story is blocked by a Bug, associate the Bug with that Story
        if (parentType === 'story' && childType === 'bug') {
          if (!bugToStoryMap.has(edge.to)) {
            bugToStoryMap.set(edge.to, edge.from);
          }
        }
        // Also: Bug blocks Story (Bug -> Story edge where Bug is from)
        if (parentType === 'bug' && childType === 'story') {
          if (!bugToStoryMap.has(edge.from)) {
            bugToStoryMap.set(edge.from, edge.to);
          }
        }
      }
    });

    // Helper to check if status matches filter
    // IMPORTANT: Empty filter = NO items pass (purely filter-based)
    // Smart Parent Preservation will add parents of visible children separately
    const statusMatches = (node, statusList) => {
      if (statusList.length === 0) return false; // No filter = nothing passes
      return statusList.some(status => 
        node.statusName?.toLowerCase() === status.toLowerCase()
      );
    };

    // Helper to check if item is overdue (using backend-calculated riskFlags)
    const isOverdue = (node) => {
      return node.riskFlags && node.riskFlags.includes('OVERDUE');
    };

    // Debug: Log overdue filter states and overdue items
    if (showOverdueIssuesOnly) {
      console.log('Overdue Issues filter active');
      const overdueItems = filteredNodes.filter(n => isOverdue(n));
      console.log('Items with OVERDUE flag:', overdueItems.map(n => ({ 
        key: n.key, 
        issueType: n.issueType, 
        riskFlags: n.riskFlags,
        dueDate: n.dueDate,
        statusCategory: n.statusCategory
      })));
    }

    // ===== Step 2: Determine which items match their respective status filters =====
    // Overdue filters work as AND conditions with status filters
    const epicMatchesFilter = new Map(); // epicKey -> boolean
    const storyMatchesFilter = new Map(); // storyKey -> boolean
    const bugMatchesFilter = new Map(); // bugKey -> boolean

    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      if (category === 'epic') {
        // Match if type matches AND status matches
        const typeMatches = selectedTypes.length === 0 || selectedTypes.includes('Epic');
        const statusMatch = statusMatches(node, selectedStatuses);
        epicMatchesFilter.set(node.key, typeMatches && statusMatch);
      } else if (category === 'story') {
        // Story: match type AND status AND (if overdue filter is on, must be overdue)
        const typeMatches = selectedTypes.length === 0 || selectedTypes.includes('Story');
        const statusMatch = statusMatches(node, selectedStatuses);
        const passesOverdueFilter = !showOverdueIssuesOnly || isOverdue(node);
        storyMatchesFilter.set(node.key, typeMatches && statusMatch && passesOverdueFilter);
      } else if (category === 'bug') {
        // Bug: match type AND status AND (if overdue filter is on, must be overdue)
        const typeMatches = selectedTypes.length === 0 || selectedTypes.includes('Bug');
        const statusMatch = statusMatches(node, selectedStatuses);
        const passesOverdueFilter = !showOverdueIssuesOnly || isOverdue(node);
        bugMatchesFilter.set(node.key, typeMatches && statusMatch && passesOverdueFilter);
      }
    });

    // ===== Step 3: Smart Parent Preservation - Calculate visibility =====
    // Key insight: We work BOTTOM-UP. Start with lowest level items that match filters,
    // then cascade UP to ensure all parents are visible.
    
    const visibleNodeKeys = new Set();
    
    // Helper function to make a node and ALL its ancestors visible
    // NOTE: When overdue filters are active, only add parents that pass the overdue criteria
    const makeVisibleWithAncestors = (nodeKey) => {
      const node = nodeByKey.get(nodeKey);
      if (!node) return;
      
      visibleNodeKeys.add(nodeKey);
      
      const category = getIssueTypeCategory(node);
      
      if (category === 'bug') {
        // Bug: Make parent Story visible (if any), then Epic
        // For overdue bugs, ALWAYS show their parent story to maintain relationship chain
        // (even if the story itself is not overdue)
        const parentStory = bugToStoryMap.get(nodeKey);
        if (parentStory && nodeByKey.has(parentStory)) {
          // Always add parent story to show the relationship chain
          visibleNodeKeys.add(parentStory);
          // Also make the story's epic visible
          const storyEpic = nodeToEpicMap.get(parentStory) || storyToEpicMap.get(parentStory);
          if (storyEpic && nodeByKey.has(storyEpic)) {
            visibleNodeKeys.add(storyEpic);
          }
        }
        // Also check direct epic link (bug directly under epic, no story)
        const parentEpic = nodeToEpicMap.get(nodeKey);
        if (parentEpic && nodeByKey.has(parentEpic)) {
          visibleNodeKeys.add(parentEpic);
        }
      } else if (category === 'story') {
        // Story: Make parent Epic visible
        const parentEpic = nodeToEpicMap.get(nodeKey) || storyToEpicMap.get(nodeKey);
        if (parentEpic && nodeByKey.has(parentEpic)) {
          visibleNodeKeys.add(parentEpic);
        }
      }
      // Epic: No parent to add
    };

    // Pass 1: Add all Epics that match their filter
    // BUT when showOverdueIssuesOnly is active, skip this pass entirely!
    // Epics will only be added as ancestors of overdue stories/bugs.
    if (!showOverdueIssuesOnly) {
      filteredNodes.forEach(node => {
        if (getIssueTypeCategory(node) === 'epic' && epicMatchesFilter.get(node.key)) {
          visibleNodeKeys.add(node.key);
        }
      });
    }

    if (showOverdueIssuesOnly) {
      console.log('After Pass 1 (Epics - skipped due to overdue filter):', Array.from(visibleNodeKeys));
    }

    // Pass 2: Add all Stories that match their filter AND cascade up to parents
    filteredNodes.forEach(node => {
      if (getIssueTypeCategory(node) === 'story' && storyMatchesFilter.get(node.key)) {
        makeVisibleWithAncestors(node.key);
      }
    });

    if (showOverdueIssuesOnly) {
      console.log('After Pass 2 (Stories):', Array.from(visibleNodeKeys));
      // Log which stories matched the filter
      const matchedStories = filteredNodes.filter(n => 
        getIssueTypeCategory(n) === 'story' && storyMatchesFilter.get(n.key)
      );
      console.log('Stories that matched filter:', matchedStories.map(s => ({
        key: s.key,
        isOverdue: isOverdue(s),
        riskFlags: s.riskFlags,
        statusName: s.statusName
      })));
    }

    // Pass 3: Add all Bugs that match their filter AND cascade up to parents (Story AND Epic)
    filteredNodes.forEach(node => {
      if (getIssueTypeCategory(node) === 'bug' && bugMatchesFilter.get(node.key)) {
        makeVisibleWithAncestors(node.key);
      }
    });

    // Pass 4: For Bugs that don't have a known Story parent but DO have an Epic,
    // ensure orphan bugs get their potential story parents added from blocking relationships
    // This handles the case where blocking relationships weren't captured initially
    // For overdue bugs, ALWAYS add story parents to show the full relationship chain
    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      if (category === 'bug' && visibleNodeKeys.has(node.key)) {
        // Bug is visible - check if there's a story linked via blocking edges
        if (!bugToStoryMap.has(node.key)) {
          // Bug has no explicit story parent - find stories from edges
          graphData.edges.forEach(edge => {
            if (edge.type === 'blocks') {
              // Check if this bug blocks a story
              if (edge.from === node.key) {
                const blockedNode = nodeByKey.get(edge.to);
                if (blockedNode && getIssueTypeCategory(blockedNode) === 'story') {
                  // Always add story to show relationship chain
                  visibleNodeKeys.add(edge.to);
                  bugToStoryMap.set(node.key, edge.to); // Record relationship
                  // Also add the story's epic
                  const storyEpic = nodeToEpicMap.get(edge.to) || storyToEpicMap.get(edge.to);
                  if (storyEpic && nodeByKey.has(storyEpic)) {
                    visibleNodeKeys.add(storyEpic);
                  }
                }
              }
              // Check if this bug is blocked by a story (reverse direction)
              if (edge.to === node.key) {
                const blockerNode = nodeByKey.get(edge.from);
                if (blockerNode && getIssueTypeCategory(blockerNode) === 'story') {
                  // Always add story to show relationship chain
                  visibleNodeKeys.add(edge.from);
                  bugToStoryMap.set(node.key, edge.from);
                  // Also add the story's epic
                  const storyEpic = nodeToEpicMap.get(edge.from) || storyToEpicMap.get(edge.from);
                  if (storyEpic && nodeByKey.has(storyEpic)) {
                    visibleNodeKeys.add(storyEpic);
                  }
                }
              }
            }
          });
        }
      }
    });

    // Pass 5: Add 'other' types (not filtered by status, but respect epic parent if any)
    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      if (category === 'other' && !node.isExternal) {
        const parentEpic = nodeToEpicMap.get(node.key);
        const parentVisible = !parentEpic || visibleNodeKeys.has(parentEpic);
        if (parentVisible) {
          visibleNodeKeys.add(node.key);
        }
      }
    });

    // External nodes: Only add if they have an edge to a visible internal node
    // This ensures external dependencies only show when their linked story/bug is visible
    const visibleInternalKeys = new Set(visibleNodeKeys); // Snapshot before adding externals
    
    filteredNodes.forEach(node => {
      if (node.isExternal) {
        // Check if this external node has any edge to a visible internal node
        const hasVisibleLink = graphData.edges.some(edge => {
          const isLinkedToThis = edge.from === node.key || edge.to === node.key;
          if (!isLinkedToThis) return false;
          
          const otherKey = edge.from === node.key ? edge.to : edge.from;
          return visibleInternalKeys.has(otherKey);
        });
        
        if (hasVisibleLink) {
          visibleNodeKeys.add(node.key);
        }
      }
    });

    // Apply the visibility filter
    filteredNodes = filteredNodes.filter(n => visibleNodeKeys.has(n.key));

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
    // BUT only for projects that already have visible nodes (to avoid empty swimlanes)
    graphData.epics?.forEach(epic => {
      const projectKey = epic.epicKey.split('-')[0];  // Extract project key from epic key
      
      // Only add synthetic epic if the project already has nodes (avoid creating empty swimlanes)
      if (!projectGroups.has(projectKey)) {
        return; // Skip - this project has no visible nodes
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
    const storyChildrenMapLayout = new Map(); // storyKey -> { bugs: [] } - for layout purposes
    const storiesWithEpic = new Set();
    const bugsWithParent = new Set(); // Bugs that have either Epic or Story as parent
    const layoutStoryToEpicMap = new Map(); // storyKey -> epicKey (for layout, tracks from edges)
    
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
              layoutStoryToEpicMap.set(edge.to, edge.from); // Track which epic this story belongs to
            } else if (childType === 'bug') {
              epicChildrenMap.get(edge.from).bugs.push(childNode);
              bugsWithParent.add(edge.to);
            }
          } else if (parentType === 'story' || parentType === 'task') {
            // Story/Task is parent of Bug
            if (childType === 'bug') {
              if (!storyChildrenMapLayout.has(edge.from)) {
                storyChildrenMapLayout.set(edge.from, { bugs: [] });
              }
              storyChildrenMapLayout.get(edge.from).bugs.push(childNode);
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
              if (!storyChildrenMapLayout.has(edge.from)) {
                storyChildrenMapLayout.set(edge.from, { bugs: [] });
              }
              // Check if bug is already in the list
              const existingBugs = storyChildrenMapLayout.get(edge.from).bugs;
              if (!existingBugs.find(b => b.key === edge.to)) {
                storyChildrenMapLayout.get(edge.from).bugs.push(toNode);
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
      
      // Skip projects with no visible nodes (empty after filtering)
      const totalNodes = group.epics.length + group.stories.length + group.bugs.length + group.others.length;
      if (totalNodes === 0) return;

      const colorScheme = sprintColors[projectIndex % sprintColors.length];
      
      // NEW LAYOUT: Each epic gets its own row with its children
      // Orphan stories/bugs (without epic) go in a combined "orphans" row at the beginning
      
      let projectStartY = currentY + swimlaneHeaderHeight + swimlanePadding;
      let maxWidth = 0;
      const projectContentStartY = projectStartY; // Remember start Y for orphan bugs positioning
      
      // Pre-calculate orphan bugs to position them in the first available row
      const orphanBugs = group.bugs.filter(b => !bugsWithParent.has(b.key));
      
      // Process each epic and its children as a "row"
      group.epics.forEach((epic, epicIndex) => {
        const children = epicChildrenMap.get(epic.key) || { stories: [], bugs: [] };
        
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
        // Keep track of which bugs belong to which story
        const storyPositions = []; // { story, y }
        const bugsByStory = new Map(); // storyKey -> { position, bugs: [] }
        
        children.stories.forEach((story, idx) => {
          const storyY = projectStartY + idx * (nodeHeight + verticalGap);
          nodePositions.set(story.key, {
            x: columnX,
            y: storyY,
            projectKey,
            columnType: 'story'
          });
          storyPositions.push({ story, y: storyY });
          
          // Initialize tracking for this story's bugs
          const storyChildren = storyChildrenMapLayout.get(story.key);
          if (storyChildren && storyChildren.bugs.length > 0) {
            bugsByStory.set(story.key, {
              position: storyY,
              bugs: storyChildren.bugs
            });
          }
        });
        if (children.stories.length > 0) columnX += nodeWidth + horizontalGap;
        
        // Position epic's direct bugs (not belonging to any story) in bug column
        // They should be stacked after all the story-based bugs
        let directBugIndex = 0;
        const bugColumnX = columnX;
        
        // Position bugs grouped by their parent story, aligned with that story
        for (const [storyKey, { position: storyY, bugs: storyBugs }] of bugsByStory.entries()) {
          storyBugs.forEach((bug, idx) => {
            nodePositions.set(bug.key, {
              x: bugColumnX,
              y: storyY + idx * (nodeHeight + verticalGap), // Offset from parent story
              projectKey,
              columnType: 'bug'
            });
          });
        }
        
        // Position epic's direct bugs (not children of any story)
        const directBugs = children.bugs;
        const bugRowStartY = projectStartY + Math.max(children.stories.length, 0) * (nodeHeight + verticalGap);
        directBugs.forEach((bug, idx) => {
          nodePositions.set(bug.key, {
            x: bugColumnX,
            y: bugRowStartY + idx * (nodeHeight + verticalGap),
            projectKey,
            columnType: 'bug'
          });
        });
        
        // Calculate actual row height
        // Minimum height is enough for the epic itself (nodeHeight + gap)
        const maxStoriesHeight = children.stories.length * (nodeHeight + verticalGap);
        const maxBugsPerStory = Math.max(
          0,
          ...Array.from(bugsByStory.values()).map(({ bugs }) => bugs.length)
        );
        const maxBugsByStoryHeight = (children.stories.length + maxBugsPerStory - 1) * (nodeHeight + verticalGap);
        const maxDirectBugsHeight = (Math.max(children.stories.length, directBugs.length)) * (nodeHeight + verticalGap);
        // Ensure minimum height for the epic even if it has no children
        const rowHeight = Math.max(nodeHeight + verticalGap, maxStoriesHeight, maxBugsByStoryHeight, maxDirectBugsHeight);
        
        if (children.bugs.length > 0 || bugsByStory.size > 0) columnX = bugColumnX + nodeWidth + horizontalGap;
        
        maxWidth = Math.max(maxWidth, columnX);
        projectStartY += rowHeight + 10; // Gap between epic rows
      });
      
      // Position orphan stories (not under any epic) and their bug children
      // NOTE: This applies whether or not there are epics above
      const orphanStories = group.stories.filter(s => !storiesWithEpic.has(s.key));
      if (orphanStories.length > 0) {
        // If we have no epics, start at projectContentStartY; if we have epics, start at current projectStartY
        const orphanStoriesStartY = group.epics.length === 0 ? projectContentStartY : projectStartY;
        let columnX = columnStartX + nodeWidth + horizontalGap; // Skip epic column
        
        // Track which bugs belong to which story
        const orphanBugsByStory = new Map(); // storyKey -> { position, bugs: [] }
        
        orphanStories.forEach((story, idx) => {
          const storyY = orphanStoriesStartY + idx * (nodeHeight + verticalGap);
          nodePositions.set(story.key, {
            x: columnX,
            y: storyY,
            projectKey,
            columnType: 'story'
          });
          
          // Initialize tracking for this story's bugs
          const storyChildren = storyChildrenMapLayout.get(story.key);
          if (storyChildren && storyChildren.bugs.length > 0) {
            orphanBugsByStory.set(story.key, {
              position: storyY,
              bugs: storyChildren.bugs
            });
          }
        });
        
        // Position bugs that are children of orphan stories, aligned with their parent
        const bugColumnX = columnX + nodeWidth + horizontalGap;
        for (const [storyKey, { position: storyY, bugs: storyBugs }] of orphanBugsByStory.entries()) {
          storyBugs.forEach((bug, idx) => {
            nodePositions.set(bug.key, {
              x: bugColumnX,
              y: storyY + idx * (nodeHeight + verticalGap), // Offset from parent story
              projectKey,
              columnType: 'bug'
            });
          });
        }
        
        maxWidth = Math.max(maxWidth, bugColumnX + nodeWidth + horizontalGap);
        
        const maxBugsPerOrphanStory = Math.max(
          0,
          ...Array.from(orphanBugsByStory.values()).map(({ bugs }) => bugs.length)
        );
        const orphanRowHeight = (orphanStories.length + maxBugsPerOrphanStory) * (nodeHeight + verticalGap);
        projectStartY = orphanStoriesStartY + orphanRowHeight + 10;  // Update projectStartY for next sections
      }
      
      // Position orphan bugs (not under any epic or story) at the START of the swimlane content
      // These go in a "virtual row" at the beginning, in the bug column
      // orphanBugs is already calculated above
      // NOTE: Only position at top if there are no epics AND no orphan stories; otherwise position after other content
      if (orphanBugs.length > 0) {
        const orphanBugsStartY = (group.epics.length === 0 && orphanStories.length === 0) ? projectContentStartY : projectStartY;
        // Use a 4th column (after others column) or rightmost position
        let columnX = columnStartX + 3 * (nodeWidth + horizontalGap); // Position in "others/orphan" column
        orphanBugs.forEach((bug, idx) => {
          nodePositions.set(bug.key, {
            x: columnX,
            y: orphanBugsStartY + idx * (nodeHeight + verticalGap), // Start at top of swimlane content
            projectKey,
            columnType: 'orphan-bug'
          });
        });
        maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        
        // Extend swimlane height if orphan bugs column is taller than other content
        const orphanBugsHeight = orphanBugs.length * (nodeHeight + verticalGap);
        const currentContentHeight = projectStartY - projectContentStartY;
        if (orphanBugsHeight > currentContentHeight) {
          projectStartY = orphanBugsStartY + orphanBugsHeight + 10;
        } else if (group.epics.length === 0 && orphanStories.length === 0) {
          // If no epics and no stories, but we have orphan bugs, advance projectStartY
          projectStartY = orphanBugsStartY + orphanBugsHeight + 10;
        }
      }
      
      // Position others (column 4, after orphan bugs column)
      if (group.others.length > 0) {
        const othersStartY = projectContentStartY; // Always start at top for others
        let columnX = columnStartX + 4 * (nodeWidth + horizontalGap);
        group.others.forEach((node, idx) => {
          nodePositions.set(node.key, {
            x: columnX,
            y: othersStartY + idx * (nodeHeight + verticalGap), // Also start at top
            projectKey,
            columnType: 'other'
          });
        });
        maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        
        // Extend swimlane height if others column is taller
        const othersHeight = group.others.length * (nodeHeight + verticalGap);
        const currentContentHeight2 = projectStartY - projectContentStartY;
        if (othersHeight > currentContentHeight2) {
          projectStartY = othersStartY + othersHeight + 10;
        }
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
    console.log('External nodes layout - currentY after all projects:', currentY, 'externalNodes:', externalNodes.length, 'swimlanes:', swimlanes.length);
    
    if (externalNodes.length > 0 && showExternalNodes) {
      const extColorScheme = { bg: '#F4F5F7', border: '#6B778C' };
      const extSwimHeight = swimlaneHeaderHeight + swimlanePadding * 2 + 
        externalNodes.length * (nodeHeight + verticalGap);
      
      externalNodes.forEach((node, idx) => {
        const nodeY = currentY + swimlaneHeaderHeight + swimlanePadding + idx * (nodeHeight + verticalGap);
        console.log('Positioning external node', node.key, 'at Y:', nodeY);
        nodePositions.set(node.key, { 
          x: columnStartX, 
          y: nodeY,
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

      // Build tooltip content based on issue type - MVP with specific fields only
      const tooltipFields = [];
      const issueTypeLower = (node.issueType || '').toLowerCase();
      const customFields = node.customFields || {};
      
      // Helper to get a custom field value by exact name (case-insensitive)
      const getCustomField = (fieldName) => {
        const key = Object.keys(customFields).find(k => k.toLowerCase() === fieldName.toLowerCase());
        if (key) {
          const value = customFields[key];
          if (Array.isArray(value)) return value.join(', ');
          return String(value);
        }
        return null;
      };
      
      // For external nodes, always show their project info
      if (node.isExternal && node.projectKey) {
        tooltipFields.push({ label: 'Project', value: node.projectKey });
      }
      
      if (issueTypeLower === 'story' || issueTypeLower.includes('story')) {
        // STORY: Assignee, Reporter, Team, Due Date, Story Points, Labels, Fix Versions, Sprint
        if (node.assigneeDisplayName) tooltipFields.push({ label: 'Assignee', value: node.assigneeDisplayName });
        if (node.reporterDisplayName) tooltipFields.push({ label: 'Reporter', value: node.reporterDisplayName });
        const team = getCustomField('Team');
        if (team) tooltipFields.push({ label: 'Team', value: team });
        if (node.dueDate) tooltipFields.push({ label: 'Due Date', value: new Date(node.dueDate).toLocaleDateString() });
        if (node.storyPoints) tooltipFields.push({ label: 'Story Points', value: node.storyPoints });
        const storyPointsCustom = getCustomField('Story Points') || getCustomField('Story point estimate');
        if (!node.storyPoints && storyPointsCustom) tooltipFields.push({ label: 'Story Points', value: storyPointsCustom });
        if (node.labels && node.labels.length > 0) tooltipFields.push({ label: 'Labels', value: node.labels.join(', ') });
        const fixVersions = getCustomField('Fix versions') || getCustomField('Fix Version/s');
        if (fixVersions) tooltipFields.push({ label: 'Fix Versions', value: fixVersions });
        const sprint = getCustomField('Sprint');
        if (sprint) tooltipFields.push({ label: 'Sprint', value: sprint });
        
      } else if (issueTypeLower === 'bug' || issueTypeLower.includes('bug') || issueTypeLower === 'defect') {
        // BUG: Priority, Severity, Assignee, Reporter, Labels
        if (node.priority) tooltipFields.push({ label: 'Priority', value: node.priority });
        const severity = getCustomField('Severity');
        if (severity) tooltipFields.push({ label: 'Severity', value: severity });
        if (node.assigneeDisplayName) tooltipFields.push({ label: 'Assignee', value: node.assigneeDisplayName });
        if (node.reporterDisplayName) tooltipFields.push({ label: 'Reporter', value: node.reporterDisplayName });
        if (node.labels && node.labels.length > 0) tooltipFields.push({ label: 'Labels', value: node.labels.join(', ') });
        
      } else if (issueTypeLower === 'epic') {
        // EPIC: Labels, Assignee
        if (node.labels && node.labels.length > 0) tooltipFields.push({ label: 'Labels', value: node.labels.join(', ') });
        if (node.assigneeDisplayName) tooltipFields.push({ label: 'Assignee', value: node.assigneeDisplayName });
        
      } else {
        // DEFAULT (other issue types): Show common fields
        if (node.priority) tooltipFields.push({ label: 'Priority', value: node.priority });
        if (node.assigneeDisplayName) tooltipFields.push({ label: 'Assignee', value: node.assigneeDisplayName });
        if (node.reporterDisplayName) tooltipFields.push({ label: 'Reporter', value: node.reporterDisplayName });
        if (node.dueDate) tooltipFields.push({ label: 'Due Date', value: new Date(node.dueDate).toLocaleDateString() });
        if (node.labels && node.labels.length > 0) tooltipFields.push({ label: 'Labels', value: node.labels.join(', ') });
      }
      
      // Always show status at the end for all issue types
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
          isExternal: node.isExternal,
          issueType: node.issueType,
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

      // Log blocking edges to verify they're using the custom type
      if (isBlocking) {
        console.log('Creating blocking edge:', edge.from, '->', edge.to, 'label:', edgeLabel, 'type: blocking');
      }

      return {
        id: `e-${edge.from}-${edge.to}-${edge.type}-${idx}`,
        source: edge.from,
        target: edge.to,
        // Use custom blocking edge type for blocking edges (positions label near source)
        type: isBlocking ? 'blocking' : 'smoothstep',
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
        data: { edgeType: edge.type },
      };
    });

    // Combine swimlane nodes (headers + separators) with issue nodes
    const allNodes = [...swimlaneNodes, ...nodes];

    return { flowNodes: allNodes, flowEdges: edges, projectSwimlanes: swimlanes };
  }, [graphData, siteUrl, showExternalNodes, selectedProjects, selectedTypes, selectedStatuses, showOverdueIssuesOnly, getStatusColor, getStatusBorderColor, sprintColors]);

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
    const height = lastSwimlane ? lastSwimlane.y + lastSwimlane.height + 50 : 500;
    console.log('Total swimlane height calculated:', height, 'from', projectSwimlanes.length, 'swimlanes');
    return height;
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

      {/* Selection Panel - Fix Versions → Projects → Sprints → Epic Status → Story Status */}
      <div className="selection-panel">
        <h3 className="selection-title">🎯 Select Scope</h3>

        <div className="selection-row">
          {/* Project Multi-Select Dropdown */}
          <div className="form-group">
            <label>Projects (or Spaces)</label>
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
                      : selectedProjects.length === projects.length
                        ? 'All projects'
                        : `${selectedProjects.length} project${selectedProjects.length > 1 ? 's' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${projectsDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {projectsDropdownOpen && (
                  <div className="multi-select-options">
                    <label className="multi-select-option select-all-option">
                      <input
                        type="checkbox"
                        checked={selectedProjects.length === projects.length && projects.length > 0}
                        onChange={() => {
                          if (selectedProjects.length === projects.length) {
                            setSelectedProjects([]);
                          } else {
                            setSelectedProjects(projects.map(p => p.key));
                          }
                        }}
                      />
                      <span>Select All</span>
                    </label>
                    <div className="select-all-divider"></div>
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

          {/* Type Multi-Select Dropdown */}
          <div className="form-group">
            <label>Type</label>
            {(selectedFixVersions.length === 0 && selectedProjects.length === 0) ? (
              <div className="info-text">Select fix version or project first</div>
            ) : loadingStatuses ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading types...
              </div>
            ) : typeOptions.length === 0 ? (
              <div className="info-text">No types found</div>
            ) : (
              <div className="multi-select-dropdown" ref={typeDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setTypeDropdownOpen(!typeDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedTypes.length === 0 
                      ? 'Select types' 
                      : selectedTypes.length === typeOptions.length
                        ? 'All types'
                        : `${selectedTypes.length} type${selectedTypes.length > 1 ? 's' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${typeDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {typeDropdownOpen && (
                  <div className="multi-select-options">
                    <label className="multi-select-option select-all-option">
                      <input
                        type="checkbox"
                        checked={selectedTypes.length === typeOptions.length && typeOptions.length > 0}
                        onChange={() => {
                          if (selectedTypes.length === typeOptions.length) {
                            setSelectedTypes([]);
                          } else {
                            setSelectedTypes([...typeOptions]);
                          }
                          setTypeDropdownOpen(false);
                        }}
                      />
                      <span>Select All</span>
                    </label>
                    <div className="select-all-divider"></div>
                    {typeOptions.map(type => (
                      <label key={type} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedTypes.includes(type)}
                          onChange={() => handleTypeToggle(type)}
                        />
                        <span>{type}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Status Multi-Select Dropdown */}
          <div className="form-group">
            <label>Status</label>
            {(selectedFixVersions.length === 0 && selectedProjects.length === 0) ? (
              <div className="info-text">Select fix version or project first</div>
            ) : loadingStatuses ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading statuses...
              </div>
            ) : statusOptions.length === 0 ? (
              <div className="info-text">No statuses found</div>
            ) : (
              <div className="multi-select-dropdown" ref={statusDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setStatusDropdownOpen(!statusDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedStatuses.length === 0 
                      ? 'Select statuses' 
                      : selectedStatuses.length === statusOptions.length
                        ? 'All statuses'
                        : `${selectedStatuses.length} status${selectedStatuses.length > 1 ? 'es' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${statusDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {statusDropdownOpen && (
                  <div className="multi-select-options">
                    <label className="multi-select-option select-all-option">
                      <input
                        type="checkbox"
                        checked={selectedStatuses.length === statusOptions.length && statusOptions.length > 0}
                        onChange={() => {
                          if (selectedStatuses.length === statusOptions.length) {
                            setSelectedStatuses([]);
                          } else {
                            setSelectedStatuses([...statusOptions]);
                          }
                          setStatusDropdownOpen(false);
                        }}
                      />
                      <span>Select All</span>
                    </label>
                    <div className="select-all-divider"></div>
                    {statusOptions.map(status => (
                      <label key={status} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedStatuses.includes(status)}
                          onChange={() => handleStatusToggle(status)}
                        />
                        <span>{status}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* More Filters Dropdown */}
          <div className="form-group">
            <label>More Filters</label>
            <div className="multi-select-dropdown" ref={moreFiltersDropdownRef}>
              <div 
                className="multi-select-trigger"
                onClick={(e) => {
                  e.stopPropagation();
                  setMoreFiltersDropdownOpen(!moreFiltersDropdownOpen);
                  setSelectedFieldForFilter(null);
                }}
              >
                <span className="multi-select-text">
                  {additionalFilters.length === 0 
                    ? 'Add filters...' 
                    : `${additionalFilters.length} filter${additionalFilters.length > 1 ? 's' : ''} active`}
                </span>
                <span className={`multi-select-arrow ${moreFiltersDropdownOpen ? 'open' : ''}`}>▼</span>
              </div>
              {moreFiltersDropdownOpen && (
                <div className="multi-select-options more-filters-dropdown" onClick={(e) => e.stopPropagation()}>
                  {selectedFieldForFilter ? (
                    // Show value input for selected field
                    <div className="filter-value-input">
                      <div className="filter-field-header">
                        <button 
                          className="back-button"
                          onClick={() => {
                            setSelectedFieldForFilter(null);
                            setMoreFiltersDropdownOpen(false);
                          }}
                        >
                          ← Back
                        </button>
                        <span>{selectedFieldForFilter.name}</span>
                      </div>
                      <div className="filter-operator-row">
                        <select 
                          id="filter-operator"
                          defaultValue="="
                        >
                          <option value="=">equals</option>
                          <option value="!=">not equals</option>
                          <option value="~">contains</option>
                          <option value="!~">not contains</option>
                          <option value="in">in (comma-separated)</option>
                          <option value="is">is empty</option>
                          <option value="is not">is not empty</option>
                        </select>
                      </div>
                      {fieldValuesCache[selectedFieldForFilter.id]?.length > 0 ? (
                        // Show dropdown if values available
                        <div className="filter-value-select">
                          <select 
                            id="filter-value-select"
                            defaultValue=""
                          >
                            <option value="" disabled>Select value...</option>
                            {fieldValuesCache[selectedFieldForFilter.id].map(val => (
                              <option key={val} value={val}>{val}</option>
                            ))}
                          </select>
                          <button
                            className="btn-add-filter"
                            onClick={() => {
                              const operator = document.getElementById('filter-operator').value;
                              const value = document.getElementById('filter-value-select').value;
                              handleConfirmFilter(
                                selectedFieldForFilter.id,
                                selectedFieldForFilter.name,
                                operator,
                                value
                              );
                            }}
                          >
                            Add Filter
                          </button>
                        </div>
                      ) : (
                        // Show text input
                        <div className="filter-value-text">
                          <input
                            id="filter-value-text"
                            type="text"
                            placeholder={loadingFieldValues ? 'Loading...' : 'Enter value...'}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                const operator = document.getElementById('filter-operator').value;
                                handleConfirmFilter(
                                  selectedFieldForFilter.id,
                                  selectedFieldForFilter.name,
                                  operator,
                                  e.target.value
                                );
                              }
                            }}
                          />
                          <button
                            className="btn-add-filter"
                            onClick={() => {
                              const operator = document.getElementById('filter-operator').value;
                              const value = document.getElementById('filter-value-text').value;
                              handleConfirmFilter(
                                selectedFieldForFilter.id,
                                selectedFieldForFilter.name,
                                operator,
                                value
                              );
                            }}
                          >
                            Add
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    // Show field list
                    <>
                      <div className="filter-search">
                        <input
                          type="text"
                          placeholder="Search fields..."
                          onChange={(e) => {
                            const searchInput = e.target;
                            const filter = searchInput.value.toLowerCase();
                            const options = searchInput.parentElement.parentElement.querySelectorAll('.filter-field-option');
                            options.forEach(opt => {
                              const text = opt.textContent.toLowerCase();
                              opt.style.display = text.includes(filter) ? '' : 'none';
                            });
                          }}
                        />
                      </div>
                      <div className="filter-fields-list">
                        {availableFields.map(field => (
                          <div 
                            key={field.id} 
                            className="filter-field-option"
                            onClick={() => handleAddFilter(field)}
                          >
                            <span className="field-name">{field.name}</span>
                            <span className="field-type">{field.type}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Active Filters Chips */}
        {additionalFilters.length > 0 && (
          <div className="active-filters-row">
            <span className="active-filters-label">Active Filters:</span>
            {additionalFilters.map((filter, index) => (
              <span key={index} className="filter-chip">
                <span className="filter-chip-text">
                  {filter.fieldName} {filter.operator} "{filter.value}"
                </span>
                <button 
                  className="filter-chip-remove"
                  onClick={() => handleRemoveFilter(index)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Controls Row: External Dependencies Toggle + Load Flow Button + Legend */}
        <div className="controls-row">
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

          {/* Load/Refresh Flow Button */}
          <div className="form-group action-group compact">
            <button
              className="btn btn-primary btn-compact"
              onClick={handleLoadFlow}
              disabled={selectedProjects.length === 0 || loadingGraph}
              style={{ textAlign: 'left', justifyContent: 'flex-start', display: 'flex', alignItems: 'center', gap: '4px' }}
            >
              {loadingGraph ? (
                <>
                  <span className="loading-spinner"></span>
                  Loading...
                </>
              ) : flowLoaded ? (
                <>🔄 Refresh Flow</>
              ) : (
                <>🚀 Load Flow</>
              )}
            </button>
          </div>

          {/* Compact Single-Line Legend */}
          <div className="compact-legend-inline">
            <span className="legend-label">Legend:</span>
            <div className="legend-chip todo">To Do</div>
            <div className="legend-chip inprogress">In Progress</div>
            <div className="legend-chip done">Done</div>
            <div className="legend-chip external">External</div>
            <div className="legend-chip overdue">Overdue</div>
            <span className="legend-divider">|</span>
            <span className="legend-link blocks">→ Blocks</span>
            <span className="legend-link child">→ Child</span>
            <span className="legend-link external">--- External</span>
            <span className="legend-divider">|</span>
            <span className="legend-flag" title="No assignee">❓</span>
            <span className="legend-flag" title="No due date">📅✗</span>
          </div>
        </div>

        {/* Selection Summary */}
        {(selectedProjects.length > 0 || selectedFixVersions.length > 0 || selectedSprints.length > 0) && (
          <div className="selection-summary" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            {/* Left side: Displayed info */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {graphData && (
                <>
                  <span className="summary-label">Displayed:</span>
                  <span className="summary-stats">
                    {(() => {
                      // Count issue types from actual issue nodes (not swimlane headers/separators)
                      const issueNodes = flowNodes.filter(n => n.type !== 'swimlaneHeader' && n.type !== 'swimlaneSeparator');
                      const epicCount = issueNodes.filter(n => {
                        const issueType = (n.data?.issueType || '').toLowerCase();
                        return issueType === 'epic';
                      }).length;
                      const storyCount = issueNodes.filter(n => {
                        const issueType = (n.data?.issueType || '').toLowerCase();
                        return issueType === 'story' || issueType === 'task';
                      }).length;
                      const bugCount = issueNodes.filter(n => {
                        const issueType = (n.data?.issueType || '').toLowerCase();
                        return issueType === 'bug';
                      }).length;
                      const externalCount = issueNodes.filter(n => n.data?.isExternal).length;
                      
                      const parts = [];
                      if (epicCount > 0) parts.push(`${epicCount} epic${epicCount !== 1 ? 's' : ''}`);
                      if (storyCount > 0) parts.push(`${storyCount} ${storyCount !== 1 ? 'stories' : 'story'}`);
                      if (bugCount > 0) parts.push(`${bugCount} bug${bugCount !== 1 ? 's' : ''}`);
                      if (externalCount > 0) parts.push(`${externalCount} external`);
                      
                      return parts.length > 0 ? parts.join(', ') : 'No items';
                    })()}
                  </span>
                </>
              )}
            </div>
            
            {/* Right side: Action buttons */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {/* Overdue Issues Button */}
              <button
                className={`btn-overdue ${showOverdueIssuesOnly ? 'active' : ''}`}
                onClick={() => setShowOverdueIssuesOnly(!showOverdueIssuesOnly)}
                title="Filter to show only overdue issues (stories and bugs past due date)"
                style={{ 
                  background: showOverdueIssuesOnly ? '#FF5630' : '#FFF0ED', 
                  color: showOverdueIssuesOnly ? 'white' : '#BF2600',
                  border: '1px solid #FF5630',
                  padding: '4px 8px',
                  borderRadius: '4px',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: showOverdueIssuesOnly ? 'bold' : 'normal'
                }}
              >
                ⏰ Overdue Issues {showOverdueIssuesOnly ? '✓' : ''}
              </button>
              {/* Reset Button */}
            <button
              className="btn-reset"
              onClick={() => {
                // Reset all dropdowns to initial state
                setSelectedFixVersions([]);
                setSelectedProjects([]);
                setSelectedSprints([]);
                setSelectedTypes([]);
                setSelectedStatuses([]);
                setAdditionalFilters([]);
                setSprints([]);
                setGraphData(null);
                setShowExternalNodes(false);
                setFlowLoaded(false);  // Reset flow loaded state on reset
                setShowOverdueIssuesOnly(false);  // Reset overdue issues filter
              }}
              title="Reset all selections"
            >
              🔄 Reset
            </button>
            
            {/* Save Config Button */}
            <button
              className="btn-save-config"
              onClick={() => setSaveConfigModalOpen(true)}
              title="Save current filter configuration"
            >
              💾 Save
            </button>
            
            {/* Load Config Dropdown */}
            <div className="config-dropdown-container" ref={loadConfigDropdownRef}>
              <button
                className="btn-load-config"
                onClick={() => setLoadConfigDropdownOpen(!loadConfigDropdownOpen)}
                title="Load saved configuration"
              >
                📂 Load {savedConfigNames.length > 0 ? `(${savedConfigNames.length})` : ''}
              </button>
              {loadConfigDropdownOpen && (
                <div className="config-dropdown-menu">
                  {savedConfigNames.length === 0 ? (
                    <div className="config-dropdown-empty">No saved configs</div>
                  ) : (
                    savedConfigNames.map(name => (
                      <div key={name} className={`config-dropdown-item ${name === defaultConfigName ? 'is-default' : ''}`}>
                        <span 
                          className="config-name"
                          onClick={() => handleLoadConfig(name)}
                        >
                          {name === defaultConfigName && <span className="default-badge">★</span>}
                          {name}
                        </span>
                        <button
                          className="config-delete-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteConfig(name);
                          }}
                          title="Delete this config"
                        >
                          ×
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
            </div>
          </div>
        )}

        {/* Save Config Modal */}
        {saveConfigModalOpen && (
          <div className="modal-overlay" onClick={() => { setSaveConfigModalOpen(false); setSaveAsDefault(false); }}>
            <div className="modal-content" onClick={e => e.stopPropagation()}>
              <h3>Save Configuration</h3>
              <input
                type="text"
                placeholder="Enter config name"
                value={newConfigName}
                onChange={e => setNewConfigName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && newConfigName.trim()) {
                    handleSaveConfig(newConfigName.trim(), saveAsDefault);
                  }
                }}
                autoFocus
              />
              <label className="save-default-checkbox">
                <input
                  type="checkbox"
                  checked={saveAsDefault}
                  onChange={e => setSaveAsDefault(e.target.checked)}
                />
                <span>Save as default (auto-load on startup)</span>
              </label>
              <div className="modal-buttons">
                <button onClick={() => { setSaveConfigModalOpen(false); setSaveAsDefault(false); }}>Cancel</button>
                <button 
                  className="btn-primary"
                  onClick={() => handleSaveConfig(newConfigName.trim() || 'My Config', saveAsDefault)}
                  disabled={!newConfigName.trim()}
                >
                  Save
                </button>
              </div>
            </div>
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
              <ReactFlowProvider>
                <ReactFlow
                  nodes={nodes}
                  edges={edges}
                  onNodesChange={onNodesChange}
                  onEdgesChange={onEdgesChange}
                  edgeTypes={edgeTypes}
                  fitView
                  fitViewOptions={{ padding: 0.2 }}
                  minZoom={0.1}
                  maxZoom={2}
                  attributionPosition="bottom-left"
                  style={{ height: totalSwimlaneHeight }}
                >
                  <Controls />
                  <Background color="#DFE1E6" gap={16} />
                  <FitViewOnChange nodes={nodes} />
                </ReactFlow>
              </ReactFlowProvider>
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
