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
  const [fixVersions, setFixVersions] = useState([]);  // FixVersionOption[]
  
  // Multi-select for projects, fix versions, and sprints
  const [selectedProjects, setSelectedProjects] = useState([]);  // string[] of project keys
  const [selectedFixVersions, setSelectedFixVersions] = useState([]);  // string[] of fix version IDs
  const [selectedSprints, setSelectedSprints] = useState([]);    // number[] of sprint IDs
  
  // Epic and Story status filters
  const [selectedEpicStatuses, setSelectedEpicStatuses] = useState([]);  // string[] of status names
  const [selectedStoryStatuses, setSelectedStoryStatuses] = useState([]);  // string[] of status names
  const [selectedBugStatuses, setSelectedBugStatuses] = useState([]);  // string[] of status names
  
  // Available status options - fetched dynamically from Jira workflows
  const [epicStatusOptions, setEpicStatusOptions] = useState([]);
  const [storyStatusOptions, setStoryStatusOptions] = useState([]);
  const [bugStatusOptions, setBugStatusOptions] = useState([]);
  
  // UI state
  const [graphData, setGraphData] = useState(null);
  const [siteUrl, setSiteUrl] = useState('');
  const [showExternalNodes, setShowExternalNodes] = useState(true);
  const [isProjectPage, setIsProjectPage] = useState(false);  // true if on project page, false if global page
  const [currentProjectKey, setCurrentProjectKey] = useState(null);  // current project key for project page
  
  // Dropdown open states for multi-select
  const [fixVersionsDropdownOpen, setFixVersionsDropdownOpen] = useState(false);
  const [projectsDropdownOpen, setProjectsDropdownOpen] = useState(false);
  const [sprintsDropdownOpen, setSprintsDropdownOpen] = useState(false);
  const [epicStatusDropdownOpen, setEpicStatusDropdownOpen] = useState(false);
  const [storyStatusDropdownOpen, setStoryStatusDropdownOpen] = useState(false);
  const [bugStatusDropdownOpen, setBugStatusDropdownOpen] = useState(false);
  
  // Refs for click-outside detection
  const fixVersionsDropdownRef = useRef(null);
  const projectsDropdownRef = useRef(null);
  const sprintsDropdownRef = useRef(null);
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
      if (fixVersionsDropdownRef.current && !fixVersionsDropdownRef.current.contains(event.target)) {
        setFixVersionsDropdownOpen(false);
      }
      if (projectsDropdownRef.current && !projectsDropdownRef.current.contains(event.target)) {
        setProjectsDropdownOpen(false);
      }
      if (sprintsDropdownRef.current && !sprintsDropdownRef.current.contains(event.target)) {
        setSprintsDropdownOpen(false);
      }
      if (epicStatusDropdownRef.current && !epicStatusDropdownRef.current.contains(event.target)) {
        setEpicStatusDropdownOpen(false);
      }
      if (storyStatusDropdownRef.current && !storyStatusDropdownRef.current.contains(event.target)) {
        setStoryStatusDropdownOpen(false);
      }
      if (bugStatusDropdownRef.current && !bugStatusDropdownRef.current.contains(event.target)) {
        setBugStatusDropdownOpen(false);
      }
      if (moreFiltersDropdownRef.current && !moreFiltersDropdownRef.current.contains(event.target)) {
        setMoreFiltersDropdownOpen(false);
        setSelectedFieldForFilter(null);
      }
      if (loadConfigDropdownRef.current && !loadConfigDropdownRef.current.contains(event.target)) {
        setLoadConfigDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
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
              setSelectedProjects(config.selectedProjects || []);
              // Note: selectedSprints will be set after sprints are fetched
              // Store them temporarily to apply after sprints load
              if (config.selectedSprints?.length > 0) {
                window._pendingDefaultSprints = config.selectedSprints;
              }
              setSelectedEpicStatuses(config.selectedEpicStatuses || []);
              setSelectedStoryStatuses(config.selectedStoryStatuses || []);
              setSelectedBugStatuses(config.selectedBugStatuses || []);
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
      setEpicStatusOptions([]);
      setStoryStatusOptions([]);
      setBugStatusOptions([]);
      setSelectedEpicStatuses([]);
      setSelectedStoryStatuses([]);
      setSelectedBugStatuses([]);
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
          setEpicStatusOptions(result.data.epicStatuses || []);
          setStoryStatusOptions(result.data.storyStatuses || []);
          setBugStatusOptions(result.data.bugStatuses || []);
          
          // Clear selections that are no longer valid
          setSelectedEpicStatuses(prev => prev.filter(s => result.data.epicStatuses.includes(s)));
          setSelectedStoryStatuses(prev => prev.filter(s => result.data.storyStatuses.includes(s)));
          setSelectedBugStatuses(prev => prev.filter(s => result.data.bugStatuses.includes(s)));
        } else {
          console.warn('Failed to load statuses:', result.error);
        }
      } catch (err) {
        console.warn('Failed to load statuses:', err.message);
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

  // Handle epic status checkbox toggle
  const handleEpicStatusToggle = useCallback((status) => {
    setSelectedEpicStatuses(prev => {
      if (prev.includes(status)) {
        return prev.filter(s => s !== status);
      } else {
        return [...prev, status];
      }
    });
  }, []);

  // Handle story status checkbox toggle
  const handleStoryStatusToggle = useCallback((status) => {
    setSelectedStoryStatuses(prev => {
      if (prev.includes(status)) {
        return prev.filter(s => s !== status);
      } else {
        return [...prev, status];
      }
    });
  }, []);

  // Handle bug status checkbox toggle
  const handleBugStatusToggle = useCallback((status) => {
    setSelectedBugStatuses(prev => {
      if (prev.includes(status)) {
        return prev.filter(s => s !== status);
      } else {
        return [...prev, status];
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
      selectedEpicStatuses,
      selectedStoryStatuses,
      selectedBugStatuses,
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
  }, [selectedProjects, selectedSprints, selectedEpicStatuses, selectedStoryStatuses, selectedBugStatuses, additionalFilters]);
  
  const handleLoadConfig = useCallback(async (configName) => {
    try {
      const result = await invoke('loadUserConfig', { configName: configName || undefined });
      if (result.success && result.data) {
        const config = result.data;
        setSelectedProjects(config.selectedProjects || []);
        setSelectedSprints(config.selectedSprints || []);
        setSelectedEpicStatuses(config.selectedEpicStatuses || []);
        setSelectedStoryStatuses(config.selectedStoryStatuses || []);
        setSelectedBugStatuses(config.selectedBugStatuses || []);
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
    if (selectedSprints.length === 0) {
      setError({ title: 'No sprints selected', message: 'Please select at least one sprint to visualize.' });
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
      
      const result = await invoke('getSprintGraph', { 
        sprintIds: selectedSprints,
        additionalFilters: filtersForBackend.length > 0 ? filtersForBackend : undefined
      });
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
  }, [selectedSprints, additionalFilters]);

  // Dismiss error
  const dismissError = useCallback(() => {
    setError(null);
  }, []);

  // Auto-load graph for ProjectPage after sprints are selected
  useEffect(() => {
    if (isProjectPage && !autoLoadTriggered && selectedSprints.length > 0 && !loadingSprints && !loadingStatuses) {
      console.log('ProjectPage: Auto-loading flow with sprints:', selectedSprints);
      setAutoLoadTriggered(true);
      handleLoadFlow();
    }
  }, [isProjectPage, autoLoadTriggered, selectedSprints, loadingSprints, loadingStatuses, handleLoadFlow]);

  // Auto-load graph when default config is loaded (GlobalPage only)
  useEffect(() => {
    if (defaultConfigLoaded && !isProjectPage && !autoLoadTriggered && selectedSprints.length > 0 && !loadingSprints && !loadingStatuses) {
      console.log('Default config: Auto-loading flow with sprints:', selectedSprints);
      setAutoLoadTriggered(true);
      handleLoadFlow();
    }
  }, [defaultConfigLoaded, isProjectPage, autoLoadTriggered, selectedSprints, loadingSprints, loadingStatuses, handleLoadFlow]);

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

    // ===== BIDIRECTIONAL CASCADING FILTER LOGIC =====
    // 
    // Rules:
    // 1. Epic is visible if: matches Epic Status filter, OR has a visible child (Story/Bug)
    // 2. Story is visible if: matches Story Status filter AND (parent Epic is visible OR no Epic)
    // 3. Bug is visible if: matches Bug Status filter AND (parent Epic is visible OR no Epic)
    // 
    // The filter works bidirectionally:
    // - Top-down: Epic filter restricts which Stories/Bugs are candidates
    // - Bottom-up: Visible Stories/Bugs force their parent Epic to be visible

    // Build parent-child relationships (Epic -> Story/Bug)
    const nodeToEpicMap = new Map(); // nodeKey -> epicKey
    
    filteredNodes.forEach(node => {
      if (node.epicKey) {
        nodeToEpicMap.set(node.key, node.epicKey);
      }
    });

    // Helper to check issue type
    const getIssueTypeCategory = (node) => {
      const issueType = (node.issueType || '').toLowerCase();
      if (issueType === 'epic') return 'epic';
      if (issueType === 'story' || issueType === 'task' || issueType === 'sub-task' || issueType === 'subtask') return 'story';
      if (issueType === 'bug') return 'bug';
      return 'other';
    };

    // Helper to check if status matches filter
    const statusMatches = (node, statusList) => {
      if (statusList.length === 0) return true; // No filter = all pass
      return statusList.some(status => 
        node.statusName?.toLowerCase() === status.toLowerCase()
      );
    };

    // Step 1: Determine which items match their respective status filters
    const epicMatchesFilter = new Map(); // epicKey -> boolean
    const storyMatchesFilter = new Map(); // storyKey -> boolean
    const bugMatchesFilter = new Map(); // bugKey -> boolean

    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      if (category === 'epic') {
        epicMatchesFilter.set(node.key, statusMatches(node, selectedEpicStatuses));
      } else if (category === 'story') {
        storyMatchesFilter.set(node.key, statusMatches(node, selectedStoryStatuses));
      } else if (category === 'bug') {
        bugMatchesFilter.set(node.key, statusMatches(node, selectedBugStatuses));
      }
    });

    // Step 2: Calculate visibility with bidirectional logic
    const visibleNodeKeys = new Set();

    // First pass: Add epics that match their filter
    filteredNodes.forEach(node => {
      if (getIssueTypeCategory(node) === 'epic' && epicMatchesFilter.get(node.key)) {
        visibleNodeKeys.add(node.key);
      }
    });

    // Second pass: Add stories that match filter AND have visible parent epic (or no epic)
    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      if (category === 'story') {
        const matchesFilter = storyMatchesFilter.get(node.key);
        const parentEpic = nodeToEpicMap.get(node.key);
        const parentVisible = !parentEpic || visibleNodeKeys.has(parentEpic);
        
        if (matchesFilter && parentVisible) {
          visibleNodeKeys.add(node.key);
          // Bottom-up: If story is visible, ensure parent epic is visible
          if (parentEpic) {
            visibleNodeKeys.add(parentEpic);
          }
        }
      }
    });

    // Third pass: Add bugs that match filter AND have visible parent epic (or no epic)
    // Also respect existing story-link logic if applicable
    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      if (category === 'bug') {
        const matchesFilter = bugMatchesFilter.get(node.key);
        const parentEpic = nodeToEpicMap.get(node.key);
        const parentVisible = !parentEpic || visibleNodeKeys.has(parentEpic);
        
        if (matchesFilter && parentVisible) {
          visibleNodeKeys.add(node.key);
          // Bottom-up: If bug is visible, ensure parent epic is visible
          if (parentEpic) {
            visibleNodeKeys.add(parentEpic);
          }
        }
      }
    });

    // Fourth pass: Re-check stories/bugs under newly visible epics (from bottom-up)
    // This handles the case where a bug made an epic visible, and now stories under that epic should be considered
    filteredNodes.forEach(node => {
      const category = getIssueTypeCategory(node);
      const parentEpic = nodeToEpicMap.get(node.key);
      
      if (category === 'story' && !visibleNodeKeys.has(node.key)) {
        const matchesFilter = storyMatchesFilter.get(node.key);
        const parentVisible = !parentEpic || visibleNodeKeys.has(parentEpic);
        if (matchesFilter && parentVisible) {
          visibleNodeKeys.add(node.key);
        }
      }
      
      if (category === 'bug' && !visibleNodeKeys.has(node.key)) {
        const matchesFilter = bugMatchesFilter.get(node.key);
        const parentVisible = !parentEpic || visibleNodeKeys.has(parentEpic);
        if (matchesFilter && parentVisible) {
          visibleNodeKeys.add(node.key);
        }
      }
    });

    // Add 'other' types (not filtered by status, but respect epic parent if any)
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
      
      // Position orphan bugs (not under any epic or story) at the START of the swimlane content
      // These go in a "virtual row" at the beginning, in the bug column
      // orphanBugs is already calculated above
      if (orphanBugs.length > 0) {
        // Use a 4th column (after others column) or rightmost position
        let columnX = columnStartX + 3 * (nodeWidth + horizontalGap); // Position in "others/orphan" column
        orphanBugs.forEach((bug, idx) => {
          nodePositions.set(bug.key, {
            x: columnX,
            y: projectContentStartY + idx * (nodeHeight + verticalGap), // Start at top of swimlane content
            projectKey,
            columnType: 'orphan-bug'
          });
        });
        maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        
        // Extend swimlane height if orphan bugs column is taller than other content
        const orphanBugsHeight = orphanBugs.length * (nodeHeight + verticalGap);
        const currentContentHeight = projectStartY - projectContentStartY;
        if (orphanBugsHeight > currentContentHeight) {
          projectStartY = projectContentStartY + orphanBugsHeight + 10;
        }
      }
      
      // Position others (column 4, after orphan bugs column)
      if (group.others.length > 0) {
        let columnX = columnStartX + 4 * (nodeWidth + horizontalGap);
        group.others.forEach((node, idx) => {
          nodePositions.set(node.key, {
            x: columnX,
            y: projectContentStartY + idx * (nodeHeight + verticalGap), // Also start at top
            projectKey,
            columnType: 'other'
          });
        });
        maxWidth = Math.max(maxWidth, columnX + nodeWidth + horizontalGap);
        
        // Extend swimlane height if others column is taller
        const othersHeight = group.others.length * (nodeHeight + verticalGap);
        const currentContentHeight2 = projectStartY - projectContentStartY;
        if (othersHeight > currentContentHeight2) {
          projectStartY = projectContentStartY + othersHeight + 10;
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
        data: { edgeType: edge.type },
      };
    });

    // Combine swimlane nodes (headers + separators) with issue nodes
    const allNodes = [...swimlaneNodes, ...nodes];

    return { flowNodes: allNodes, flowEdges: edges, projectSwimlanes: swimlanes };
  }, [graphData, siteUrl, showExternalNodes, selectedProjects, selectedEpicStatuses, selectedStoryStatuses, selectedBugStatuses, getStatusColor, getStatusBorderColor, sprintColors]);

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

      {/* Selection Panel - Fix Versions → Projects → Sprints → Epic Status → Story Status */}
      <div className="selection-panel">
        <h3 className="selection-title">🎯 Select Scope</h3>

        <div className="selection-row">
          {/* Fix Versions Multi-Select Dropdown */}
          <div className="form-group">
            <label>Fix Version(s)</label>
            {loadingFixVersions ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading versions...
              </div>
            ) : fixVersions.length === 0 ? (
              <div className="info-text">No fix versions found</div>
            ) : (
              <div className="multi-select-dropdown" ref={fixVersionsDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setFixVersionsDropdownOpen(!fixVersionsDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedFixVersions.length === 0 
                      ? 'Select fix versions...' 
                      : `${selectedFixVersions.length} version${selectedFixVersions.length > 1 ? 's' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${fixVersionsDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {fixVersionsDropdownOpen && (
                  <div className="multi-select-options">
                    {fixVersions.map(v => (
                      <label key={v.id} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedFixVersions.includes(v.id)}
                          onChange={() => handleFixVersionToggle(v.id)}
                        />
                        <span>
                          {v.released ? '✅ ' : '🔜 '}
                          {v.name} ({v.projectKey})
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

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
            ) : (selectedProjects.length === 0 && selectedFixVersions.length === 0) ? (
              <div className="info-text">Select a fix version or project first</div>
            ) : sprints.length === 0 ? (
              <div className="info-text">No sprints found</div>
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

          {/* Epic Status Multi-Select Dropdown */}
          <div className="form-group">
            <label>Epic Status</label>
            {(selectedFixVersions.length === 0 && selectedProjects.length === 0) ? (
              <div className="info-text">Select fix version or project first</div>
            ) : loadingStatuses ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading statuses...
              </div>
            ) : epicStatusOptions.length === 0 ? (
              <div className="info-text">No epic statuses found</div>
            ) : (
              <div className="multi-select-dropdown" ref={epicStatusDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setEpicStatusDropdownOpen(!epicStatusDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedEpicStatuses.length === 0 
                      ? 'Select statuses' 
                      : selectedEpicStatuses.length === epicStatusOptions.length
                        ? 'All statuses'
                        : `${selectedEpicStatuses.length} status${selectedEpicStatuses.length > 1 ? 'es' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${epicStatusDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {epicStatusDropdownOpen && (
                  <div className="multi-select-options">
                    <label className="multi-select-option select-all-option">
                      <input
                        type="checkbox"
                        checked={selectedEpicStatuses.length === epicStatusOptions.length && epicStatusOptions.length > 0}
                        onChange={() => {
                          if (selectedEpicStatuses.length === epicStatusOptions.length) {
                            setSelectedEpicStatuses([]);
                          } else {
                            setSelectedEpicStatuses([...epicStatusOptions]);
                          }
                        }}
                      />
                      <span>Select All</span>
                    </label>
                    <div className="select-all-divider"></div>
                    {epicStatusOptions.map(status => (
                      <label key={status} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedEpicStatuses.includes(status)}
                          onChange={() => handleEpicStatusToggle(status)}
                        />
                        <span>{status}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Story Status Multi-Select Dropdown */}
          <div className="form-group">
            <label>Story Status</label>
            {(selectedFixVersions.length === 0 && selectedProjects.length === 0) ? (
              <div className="info-text">Select fix version or project first</div>
            ) : loadingStatuses ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading statuses...
              </div>
            ) : storyStatusOptions.length === 0 ? (
              <div className="info-text">No story statuses found</div>
            ) : (
              <div className="multi-select-dropdown" ref={storyStatusDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setStoryStatusDropdownOpen(!storyStatusDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedStoryStatuses.length === 0 
                      ? 'Select statuses' 
                      : selectedStoryStatuses.length === storyStatusOptions.length
                        ? 'All statuses'
                        : `${selectedStoryStatuses.length} status${selectedStoryStatuses.length > 1 ? 'es' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${storyStatusDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {storyStatusDropdownOpen && (
                  <div className="multi-select-options">
                    <label className="multi-select-option select-all-option">
                      <input
                        type="checkbox"
                        checked={selectedStoryStatuses.length === storyStatusOptions.length && storyStatusOptions.length > 0}
                        onChange={() => {
                          if (selectedStoryStatuses.length === storyStatusOptions.length) {
                            setSelectedStoryStatuses([]);
                          } else {
                            setSelectedStoryStatuses([...storyStatusOptions]);
                          }
                        }}
                      />
                      <span>Select All</span>
                    </label>
                    <div className="select-all-divider"></div>
                    {storyStatusOptions.map(status => (
                      <label key={status} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedStoryStatuses.includes(status)}
                          onChange={() => handleStoryStatusToggle(status)}
                        />
                        <span>{status}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bug Status Multi-Select Dropdown */}
          <div className="form-group">
            <label>Bug Status</label>
            {(selectedFixVersions.length === 0 && selectedProjects.length === 0) ? (
              <div className="info-text">Select fix version or project first</div>
            ) : loadingStatuses ? (
              <div className="loading-text">
                <span className="loading-spinner"></span>
                Loading statuses...
              </div>
            ) : bugStatusOptions.length === 0 ? (
              <div className="info-text">No bug statuses found</div>
            ) : (
              <div className="multi-select-dropdown" ref={bugStatusDropdownRef}>
                <div 
                  className="multi-select-trigger"
                  onClick={() => setBugStatusDropdownOpen(!bugStatusDropdownOpen)}
                >
                  <span className="multi-select-text">
                    {selectedBugStatuses.length === 0 
                      ? 'Select statuses' 
                      : selectedBugStatuses.length === bugStatusOptions.length
                        ? 'All statuses'
                        : `${selectedBugStatuses.length} status${selectedBugStatuses.length > 1 ? 'es' : ''} selected`}
                  </span>
                  <span className={`multi-select-arrow ${bugStatusDropdownOpen ? 'open' : ''}`}>▼</span>
                </div>
                {bugStatusDropdownOpen && (
                  <div className="multi-select-options">
                    <label className="multi-select-option select-all-option">
                      <input
                        type="checkbox"
                        checked={selectedBugStatuses.length === bugStatusOptions.length && bugStatusOptions.length > 0}
                        onChange={() => {
                          if (selectedBugStatuses.length === bugStatusOptions.length) {
                            setSelectedBugStatuses([]);
                          } else {
                            setSelectedBugStatuses([...bugStatusOptions]);
                          }
                        }}
                      />
                      <span>Select All</span>
                    </label>
                    <div className="select-all-divider"></div>
                    {bugStatusOptions.map(status => (
                      <label key={status} className="multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedBugStatuses.includes(status)}
                          onChange={() => handleBugStatusToggle(status)}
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
                onClick={() => {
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
                <div className="multi-select-options more-filters-dropdown">
                  {selectedFieldForFilter ? (
                    // Show value input for selected field
                    <div className="filter-value-input">
                      <div className="filter-field-header">
                        <button 
                          className="back-button"
                          onClick={() => setSelectedFieldForFilter(null)}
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
          <div className="selection-summary">
            <span className="summary-label">Selected:</span>
            <span className="summary-stats">
              {selectedFixVersions.length > 0 && `• ${selectedFixVersions.length} fix version${selectedFixVersions.length !== 1 ? 's' : ''} `}
              • {selectedProjects.length} project{selectedProjects.length !== 1 ? 's' : ''}
              • {selectedSprints.length} sprint{selectedSprints.length !== 1 ? 's' : ''}
            </span>
            {graphData && (
              <>
                <span className="summary-label" style={{ marginLeft: '12px' }}>Displayed:</span>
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
            {/* Reset Button */}
            <button
              className="btn-reset"
              onClick={() => {
                // Reset all dropdowns to initial state
                setSelectedFixVersions([]);
                setSelectedProjects([]);
                setSelectedSprints([]);
                setSelectedEpicStatuses([]);
                setSelectedStoryStatuses([]);
                setSelectedBugStatuses([]);
                setAdditionalFilters([]);
                setSprints([]);
                setGraphData(null);
                setShowExternalNodes(true);
              }}
              title="Reset all selections"
            >
              🔄 Reset
            </button>
            {/* Refresh Button */}
            <button
              className="btn-refresh"
              onClick={handleLoadFlow}
              disabled={selectedSprints.length === 0 || loadingGraph}
              title="Refresh data while keeping selections"
            >
              {loadingGraph ? '⏳' : '🔃'} Refresh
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
