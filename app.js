/**
 * TideTracker Canada - Application Logic
 * Integrates Canadian DFO Integrated Water Level System (IWLS) API
 * and OpenStreetMap Nominatim Geocoding API
 */
// Register PWA Service Worker
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js')
            .then(reg => console.log('Service Worker registered successfully:', reg.scope))
            .catch(err => console.error('Service Worker registration failed:', err));
    });
}

// Global App State
const state = {
    stations: [],
    selectedStation: null,
    currentDate: new Date().toISOString().split('T')[0], // YYYY-MM-DD
    isMetric: false, // false = feet/miles, true = meters/kilometers
    predictions3Day: [], // HILO extremes with inferred types
    predictions24h: [], // 15-minute interval data for chart
    chartInstance: null,
    countdownInterval: null,
    liveInterval: null,
    searchedCoords: null // Coordinates of search results
};

// DOM Elements
const elements = {
    searchInput: document.getElementById('searchInput'),
    searchBtn: document.getElementById('searchBtn'),
    geocodeBtn: document.getElementById('geocodeBtn'),
    clearSearch: document.getElementById('clearSearch'),
    stationSelect: document.getElementById('stationSelect'),
    unitToggle: document.getElementById('unitToggle'),
    labelEnglish: document.getElementById('labelEnglish'),
    labelMetric: document.getElementById('labelMetric'),
    alertBox: document.getElementById('alertBox'),
    alertMessage: document.getElementById('alertMessage'),
    closeAlert: document.getElementById('closeAlert'),
    dashboard: document.getElementById('dashboard'),
    welcomePanel: document.getElementById('welcomePanel'),
    welcomeLocateBtn: document.getElementById('welcomeLocateBtn'),
    dateSelect: document.getElementById('dateSelect'),
    currentHeight: document.getElementById('currentHeight'),
    currentUnit: document.getElementById('currentUnit'),
    tideTrend: document.getElementById('tideTrend'),
    trendText: document.getElementById('trendText'),
    nextEventCard: document.getElementById('nextEventCard'),
    nextEventLabel: document.getElementById('nextEventLabel'),
    nextEventCountdown: document.getElementById('nextEventCountdown'),
    nextEventTime: document.getElementById('nextEventTime'),
    waterLevelVisual: document.getElementById('waterLevelVisual'),
    tideTableBody: document.getElementById('tideTableBody'),
    stationName: document.getElementById('stationName'),
    stationId: document.getElementById('stationId'),
    stationAltName: document.getElementById('stationAltName'),
    stationCoords: document.getElementById('stationCoords'),
    stationTimezone: document.getElementById('stationTimezone'),
    distanceContainer: document.getElementById('distanceContainer'),
    stationDistance: document.getElementById('stationDistance'),
    tideChart: document.getElementById('tideChart')
};

// --- Cookie Utilities ---

function setCookie(name, value, days) {
    const expires = new Date();
    expires.setTime(expires.getTime() + (days * 24 * 60 * 60 * 1000));
    document.cookie = `${name}=${value};expires=${expires.toUTCString()};path=/`;
}

function getCookie(name) {
    const nameEQ = name + "=";
    const ca = document.cookie.split(';');
    for (let i = 0; i < ca.length; i++) {
        let c = ca[i];
        while (c.charAt(0) === ' ') c = c.substring(1);
        if (c.indexOf(nameEQ) === 0) return c.substring(nameEQ.length);
    }
    return null;
}

// --- Initialization ---

document.addEventListener('DOMContentLoaded', async () => {
    // Initialize Lucide icons
    lucide.createIcons();
    
    // Set default date input value to today
    elements.dateSelect.value = state.currentDate;
    
    // Bind Event Listeners
    setupEventListeners();
    
    // Load Canadian Tide Stations list
    await loadStationsList();
    
    // Load last used station from cookie if available
    const lastStationId = getCookie('lastStationId');
    if (lastStationId && state.stations.length > 0) {
        const station = state.stations.find(s => s.id === lastStationId);
        if (station) {
            selectStation(lastStationId);
        } else {
            // Clear invalid cookie
            setCookie('lastStationId', '', -1);
        }
    }
});

// --- Event Listeners Setup ---

function setupEventListeners() {
    // Search elements
    elements.searchBtn.addEventListener('click', handleSearch);
    elements.searchInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') handleSearch();
    });
    elements.searchInput.addEventListener('input', () => {
        if (elements.searchInput.value.trim() !== '') {
            elements.clearSearch.classList.remove('hidden');
        } else {
            elements.clearSearch.classList.add('hidden');
        }
    });
    elements.clearSearch.addEventListener('click', () => {
        elements.searchInput.value = '';
        elements.clearSearch.classList.add('hidden');
        elements.searchInput.focus();
    });
    
    // Geolocation locate buttons
    elements.geocodeBtn.addEventListener('click', handleGeolocation);
    elements.welcomeLocateBtn.addEventListener('click', handleGeolocation);
    
    // Station dropdown selection change
    elements.stationSelect.addEventListener('change', (e) => {
        const stationId = e.target.value;
        if (stationId) {
            state.searchedCoords = null; // Reset distance calculation since chosen directly
            elements.distanceContainer.classList.add('hidden');
            selectStation(stationId);
        }
    });
    
    // Quick select chips
    document.querySelectorAll('.chip').forEach(chip => {
        chip.addEventListener('click', () => {
            const query = chip.getAttribute('data-query');
            elements.searchInput.value = query;
            elements.clearSearch.classList.remove('hidden');
            handleSearch();
        });
    });
    
    // Date selection change
    elements.dateSelect.addEventListener('change', (e) => {
        state.currentDate = e.target.value;
        if (state.selectedStation) {
            refreshTideData();
        }
    });
    
    // Unit toggle change
    elements.unitToggle.addEventListener('change', (e) => {
        state.isMetric = e.target.checked;
        if (state.isMetric) {
            elements.labelEnglish.classList.remove('active');
            elements.labelMetric.classList.add('active');
        } else {
            elements.labelEnglish.classList.add('active');
            elements.labelMetric.classList.remove('active');
        }
        
        // Refresh UI calculations with new units
        if (state.selectedStation) {
            updateDashboardUI();
        }
    });
    
    // Alert close button
    elements.closeAlert.addEventListener('click', hideAlert);
}

// --- Alert Functions ---

function showAlert(message) {
    elements.alertMessage.textContent = message;
    elements.alertBox.classList.remove('hidden');
}

function hideAlert() {
    elements.alertBox.classList.add('hidden');
}

// --- Station List Fetch & Populate ---

async function loadStationsList() {
    const cacheKey = 'canadian_tide_stations';
    const cacheTimeKey = 'canadian_tide_stations_fetched';
    const cacheExpiry = 30 * 24 * 60 * 60 * 1000; // 30 days in ms
    
    const cachedData = localStorage.getItem(cacheKey);
    const cachedTime = localStorage.getItem(cacheTimeKey);
    const now = Date.now();
    
    if (cachedData && cachedTime && (now - cachedTime < cacheExpiry)) {
        try {
            state.stations = JSON.parse(cachedData);
            populateStationDropdown(state.stations);
            return;
        } catch (e) {
            console.error('Error parsing cached station list, refetching...', e);
        }
    }
    
    try {
        const response = await fetch('https://api-iwls.dfo-mpo.gc.ca/api/v1/stations');
        if (!response.ok) throw new Error('Failed to fetch stations list from DFO IWLS.');
        
        const data = await response.json();
        
        // Filter stations that offer High/Low predictions
        // They must have timeSeries with code 'wlp-hilo'
        const filteredStations = data.filter(s => 
            s.timeSeries && s.timeSeries.some(ts => ts.code === 'wlp-hilo')
        );
        
        // Map names and coordinates for each station
        const stationsList = filteredStations.map(s => ({
            id: s.id,
            code: s.code,
            name: s.officialName,
            altName: s.alternativeName || '',
            lat: s.latitude,
            lng: s.longitude,
            operating: s.operating
        }));
        
        // Sort alphabetically by name
        stationsList.sort((a, b) => a.name.localeCompare(b.name));
        
        // Cache data
        localStorage.setItem(cacheKey, JSON.stringify(stationsList));
        localStorage.setItem(cacheTimeKey, now.toString());
        
        state.stations = stationsList;
        populateStationDropdown(state.stations);
    } catch (error) {
        console.error(error);
        showAlert('Could not load Canadian tide stations list. Please check your connection and refresh.');
    }
}

function populateStationDropdown(stations) {
    // Group stations by estimated geographic regions based on longitude
    const regionsMap = {
        'Pacific Coast (BC)': [],
        'Central & Arctic': [],
        'Quebec & St. Lawrence': [],
        'Atlantic Coast (NS, NB, PE, NL)': []
    };
    
    stations.forEach(station => {
        const groupName = getStationGroup(station.lat, station.lng);
        regionsMap[groupName].push(station);
    });
    
    // Clear and build the select elements
    elements.stationSelect.innerHTML = '<option value="" disabled selected>-- Select a Canadian Tide Station --</option>';
    
    const sortedGroups = [
        'Pacific Coast (BC)',
        'Quebec & St. Lawrence',
        'Atlantic Coast (NS, NB, PE, NL)',
        'Central & Arctic'
    ];
    
    sortedGroups.forEach(groupName => {
        if (regionsMap[groupName].length === 0) return;
        
        const optGroup = document.createElement('optgroup');
        optGroup.label = groupName;
        
        // Sort stations in this region by name
        regionsMap[groupName].sort((a, b) => a.name.localeCompare(b.name));
        
        regionsMap[groupName].forEach(station => {
            const option = document.createElement('option');
            option.value = station.id;
            option.textContent = `${station.name} (${station.code})`;
            optGroup.appendChild(option);
        });
        
        elements.stationSelect.appendChild(optGroup);
    });
}

// Establishes a rough geographic grouping based on coordinates
function getStationGroup(lat, lng) {
    if (lng <= -120) {
        return 'Pacific Coast (BC)';
    } else if (lng > -120 && lng <= -85) {
        return 'Central & Arctic';
    } else if (lng > -85 && lng <= -69) {
        if (lat > 60) return 'Central & Arctic';
        return 'Quebec & St. Lawrence';
    } else if (lng > -69 && lng <= -60) {
        if (lat > 52) return 'Central & Arctic';
        return 'Quebec & St. Lawrence';
    } else {
        return 'Atlantic Coast (NS, NB, PE, NL)';
    }
}

// Coordinate timezone heuristic for Canada
function getCanadianTimezone(lat, lng) {
    if (lng > -54.5) {
        return 'America/St_Johns'; // Newfoundland Time (UTC-3.5)
    } else if (lng > -69.0) {
        return 'America/Halifax'; // Atlantic Time (UTC-4)
    } else if (lng > -85.0) {
        return 'America/Toronto'; // Eastern Time (UTC-5)
    } else if (lng > -102.0) {
        return 'America/Winnipeg'; // Central Time (UTC-6)
    } else if (lng > -120.0) {
        return 'America/Edmonton'; // Mountain Time (UTC-7)
    } else {
        return 'America/Vancouver'; // Pacific Time (UTC-8)
    }
}

// Timezone name map for user-friendly display
function getTimezoneLabel(tzId) {
    const labels = {
        'America/St_Johns': 'Newfoundland Time (NST/NDT)',
        'America/Halifax': 'Atlantic Time (AST/ADT)',
        'America/Toronto': 'Eastern Time (EST/EDT)',
        'America/Winnipeg': 'Central Time (CST/CDT)',
        'America/Edmonton': 'Mountain Time (MST/MDT)',
        'America/Vancouver': 'Pacific Time (PST/PDT)'
    };
    return labels[tzId] || tzId;
}

// --- Geolocation & Search Handling ---

async function handleSearch() {
    const query = elements.searchInput.value.trim();
    if (!query) return;
    
    hideAlert();
    setSearchingState(true);
    
    try {
        // Query OpenStreetMap Nominatim for geocoding
        const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1`;
        
        const response = await fetch(url);
        if (!response.ok) throw new Error('Geocoding service returned an error.');
        
        const results = await response.json();
        
        if (results && results.length > 0) {
            const loc = results[0];
            const lat = parseFloat(loc.lat);
            const lng = parseFloat(loc.lon);
            
            state.searchedCoords = { lat, lng };
            
            // Find the closest tide station
            findAndSelectNearestStation(lat, lng);
        } else {
            showAlert(`Could not find coordinates for "${query}". Try adding a province or country (e.g. "Halifax, NS").`);
            setSearchingState(false);
        }
    } catch (error) {
        console.error(error);
        showAlert('Error contacting geocoding service. Searching popular stations directly...');
        
        // Fallback: direct name search
        const matches = state.stations.filter(s => 
            s.name.toLowerCase().includes(query.toLowerCase()) || 
            s.altName.toLowerCase().includes(query.toLowerCase())
        );
        if (matches.length > 0) {
            state.searchedCoords = null;
            elements.distanceContainer.classList.add('hidden');
            selectStation(matches[0].id);
        } else {
            showAlert(`No tide station matches found for "${query}".`);
            setSearchingState(false);
        }
    }
}

function handleGeolocation() {
    hideAlert();
    if (!navigator.geolocation) {
        showAlert('Geolocation is not supported by your browser.');
        return;
    }
    
    setSearchingState(true);
    
    navigator.geolocation.getCurrentPosition(
        (position) => {
            const lat = position.coords.latitude;
            const lng = position.coords.longitude;
            state.searchedCoords = { lat, lng };
            
            elements.searchInput.value = `My Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
            elements.clearSearch.classList.remove('hidden');
            
            findAndSelectNearestStation(lat, lng);
        },
        (error) => {
            console.warn(error);
            let errMsg = 'Could not access your location. ';
            if (error.code === error.PERMISSION_DENIED) {
                errMsg += 'Please enable location permissions in your browser.';
            } else {
                errMsg += 'Please try typing your location in the search bar.';
            }
            showAlert(errMsg);
            setSearchingState(false);
        },
        { enableHighAccuracy: true, timeout: 8000 }
    );
}

function setSearchingState(isSearching) {
    if (isSearching) {
        elements.searchBtn.disabled = true;
        elements.searchBtn.innerHTML = '<span class="loading-spinner"></span><span>Locating...</span>';
        elements.geocodeBtn.disabled = true;
    } else {
        elements.searchBtn.disabled = false;
        elements.searchBtn.innerHTML = '<span>Search</span>';
        elements.geocodeBtn.disabled = false;
    }
}

// Distance matching in kilometers
function findAndSelectNearestStation(lat, lng) {
    if (state.stations.length === 0) {
        showAlert('Stations database not loaded yet. Retrying...');
        setSearchingState(false);
        return;
    }
    
    let closestStation = null;
    let minDistance = Infinity;
    
    state.stations.forEach(station => {
        const dist = getHaversineDistanceKm(lat, lng, station.lat, station.lng);
        if (dist < minDistance) {
            minDistance = dist;
            closestStation = station;
        }
    });
    
    if (closestStation) {
        // Show calculated distance in UI details card
        elements.distanceContainer.classList.remove('hidden');
        
        // Format distance based on Metric vs English units
        updateDistanceDisplay(minDistance);
        
        // Save distance in state for live unit switches
        state.selectedStationDistanceKm = minDistance;
        
        // Warning if the closest station is over 150 km away
        if (minDistance > 150) {
            showAlert(`Note: The nearest Canadian tide prediction station is ${minDistance.toFixed(0)} km away in ${closestStation.name}. Predictions may vary locally.`);
        }
        
        selectStation(closestStation.id);
    } else {
        showAlert('Could not match search with any tidal prediction station.');
        setSearchingState(false);
    }
}

// Haversine formula in kilometers
function getHaversineDistanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371; // Earth's radius in kilometers
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = 
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function updateDistanceDisplay(distKm) {
    if (state.isMetric) {
        elements.stationDistance.textContent = `${distKm.toFixed(1)} km`;
    } else {
        const distMiles = distKm * 0.621371;
        elements.stationDistance.textContent = `${distMiles.toFixed(1)} miles`;
    }
}

// --- Station Selection & Data Loading ---

function selectStation(stationId) {
    // Save selected station ID in a cookie for persistence
    if (stationId) {
        setCookie('lastStationId', stationId, 30);
    }
    const station = state.stations.find(s => s.id === stationId);
    if (!station) return;
    
    state.selectedStation = station;
    
    // Sync dropdown select
    elements.stationSelect.value = stationId;
    
    // Hide geocoding loader state if active
    setSearchingState(false);
    
    // Display dashboard panels
    elements.welcomePanel.classList.add('hidden');
    elements.dashboard.classList.remove('hidden');
    
    // Populate static station details
    elements.stationName.textContent = station.name;
    elements.stationId.textContent = station.code;
    elements.stationAltName.textContent = station.altName || '--';
    elements.stationCoords.textContent = `${station.lat.toFixed(4)}°N, ${Math.abs(station.lng).toFixed(4)}°W`;
    
    const tzId = getCanadianTimezone(station.lat, station.lng);
    elements.stationTimezone.textContent = getTimezoneLabel(tzId);
    
    // Fetch predictions data
    refreshTideData();
}

async function refreshTideData() {
    if (!state.selectedStation) return;
    
    // Clear active countdown timers
    clearInterval(state.countdownInterval);
    clearInterval(state.liveInterval);
    
    // Show table loading state
    elements.tideTableBody.innerHTML = '<tr><td colspan="4" class="loading-cell"><span class="loading-spinner"></span>Loading predictions...</td></tr>';
    
    const stationId = state.selectedStation.id;
    
    // Build query time windows.
    // The Canadian API operates in UTC. To ensure we capture the full local days
    // regardless of the timezone, we fetch a wider window and filter locally.
    const selectedDate = state.currentDate; // YYYY-MM-DD
    const baseDate = new Date(selectedDate + 'T00:00:00');
    
    // Fetch HILO extremes for a 3-day local window (Yesterday, Today, Tomorrow)
    // We request from 18 hours before selected day to 42 hours after to cover all offsets
    const hiloFromDate = new Date(baseDate.getTime() - 18 * 60 * 60 * 1000);
    const hiloToDate = new Date(baseDate.getTime() + 42 * 60 * 60 * 1000);
    
    // Fetch 24h predictions for chart (resolution = 15 minutes)
    // We request from 12 hours before to 36 hours after select date
    const chartFromDate = new Date(baseDate.getTime() - 12 * 60 * 60 * 1000);
    const chartToDate = new Date(baseDate.getTime() + 36 * 60 * 60 * 1000);
    
    try {
        const hiloUrl = `https://api-iwls.dfo-mpo.gc.ca/api/v1/stations/${stationId}/data?time-series-code=wlp-hilo&from=${hiloFromDate.toISOString()}&to=${hiloToDate.toISOString()}`;
        const chartUrl = `https://api-iwls.dfo-mpo.gc.ca/api/v1/stations/${stationId}/data?time-series-code=wlp&from=${chartFromDate.toISOString()}&to=${chartToDate.toISOString()}&resolution=FIFTEEN_MINUTES`;
        
        // Execute API requests concurrently
        const [hiloRes, chartRes] = await Promise.all([
            fetch(hiloUrl),
            fetch(chartUrl)
        ]);
        
        if (!hiloRes.ok || !chartRes.ok) throw new Error('Canadian Tide API returned an error.');
        
        const [hiloRaw, chartRaw] = await Promise.all([
            hiloRes.json(),
            chartRes.json()
        ]);
        
        if (hiloRaw.error || chartRaw.error) {
            throw new Error(hiloRaw.error?.message || chartRaw.error?.message || 'Data is unavailable for this station.');
        }
        
        // Process data
        const tzId = getCanadianTimezone(state.selectedStation.lat, state.selectedStation.lng);
        
        // 1. Process 3-Day HILO predictions:
        // Filter elements to fit exactly in Yesterday, Today, Tomorrow (local station time)
        const localExtremes = [];
        const baseDateLocal = new Date(selectedDate + 'T00:00:00');
        const yesterdayLocal = new Date(baseDateLocal); yesterdayLocal.setDate(baseDateLocal.getDate() - 1);
        const tomorrowLocal = new Date(baseDateLocal); tomorrowLocal.setDate(baseDateLocal.getDate() + 1);
        
        const yestStr = yesterdayLocal.toISOString().split('T')[0];
        const tomStr = tomorrowLocal.toISOString().split('T')[0];
        
        hiloRaw.forEach(p => {
            const { localDate, localTime } = formatUtcToLocal(p.eventDate, tzId);
            if (localDate === selectedDate || localDate === yestStr || localDate === tomStr) {
                localExtremes.push({
                    eventDate: p.eventDate, // Keep original UTC for calculations
                    localDate: localDate,
                    localTime: localTime,
                    value: p.value // Default: meters
                });
            }
        });
        
        // Label extremes as High (H) or Low (L)
        state.predictions3Day = labelHiLo(localExtremes);
        
        // 2. Process 24-hour predictions:
        // Filter predictions to match only the selected local day (Today)
        const local24h = [];
        chartRaw.forEach(p => {
            const { localDate, localTime } = formatUtcToLocal(p.eventDate, tzId);
            if (localDate === selectedDate) {
                local24h.push({
                    eventDate: p.eventDate,
                    localTime: localTime,
                    value: p.value
                });
            }
        });
        
        // Sort chronologically
        local24h.sort((a, b) => new Date(a.eventDate) - new Date(b.eventDate));
        state.predictions24h = local24h;
        
        // Render Dashboard Content
        updateDashboardUI();
        
        // Setup live updates loop
        setupLiveUpdates();
        
    } catch (e) {
        console.error(e);
        elements.tideTableBody.innerHTML = `<tr><td colspan="4" class="loading-cell text-error"><i data-lucide="alert-triangle" class="inline-icon"></i> Error: ${e.message || 'Failed to retrieve tide prediction data.'}</td></tr>`;
        lucide.createIcons();
    }
}

// High/Low Tide type inference algorithm
function labelHiLo(predictions) {
    if (predictions.length === 0) return predictions;
    
    // Sort chronologically
    predictions.sort((a, b) => new Date(a.eventDate) - new Date(b.eventDate));
    
    for (let i = 0; i < predictions.length; i++) {
        const current = predictions[i];
        let type = '';
        
        if (i > 0) {
            const prev = predictions[i-1];
            type = parseFloat(current.value) > parseFloat(prev.value) ? 'H' : 'L';
        } else if (i < predictions.length - 1) {
            const next = predictions[i+1];
            type = parseFloat(current.value) < parseFloat(next.value) ? 'H' : 'L';
        } else {
            type = 'H'; // Fallback
        }
        
        current.type = type;
    }
    
    // Ensure strict alternation to filter out boundary anomalies
    for (let i = 1; i < predictions.length; i++) {
        if (predictions[i].type === predictions[i-1].type) {
            predictions[i].type = predictions[i-1].type === 'H' ? 'L' : 'H';
        }
    }
    
    return predictions;
}

// --- Live calculations & Timers ---

function setupLiveUpdates() {
    runLiveCalculations();
    
    // Update live height metrics every 1 minute
    state.liveInterval = setInterval(runLiveCalculations, 60 * 1000);
    
    // Update countdown timers every 1 second
    state.countdownInterval = setInterval(updateTideCountdown, 1000);
}

function runLiveCalculations() {
    if (!state.selectedStation || state.predictions24h.length === 0) return;
    
    const tzId = getCanadianTimezone(state.selectedStation.lat, state.selectedStation.lng);
    const localTimeStr = getStationLocalTime(tzId); // YYYY-MM-DD HH:MM:SS
    const nowLocalTime = localTimeStr.substring(11, 16); // HH:MM
    
    let height = null;
    let trend = 'stable';
    
    const len = state.predictions24h.length;
    
    // Bracket current time inside the 15-minute intervals
    for (let i = 0; i < len - 1; i++) {
        const p1 = state.predictions24h[i];
        const p2 = state.predictions24h[i+1];
        
        if (nowLocalTime >= p1.localTime && nowLocalTime <= p2.localTime) {
            const t1 = timeStrToMinutes(p1.localTime);
            const t2 = timeStrToMinutes(p2.localTime);
            const tNow = timeStrToMinutes(nowLocalTime);
            
            const ratio = (tNow - t1) / (t2 - t1);
            const h1 = parseFloat(p1.value);
            const h2 = parseFloat(p2.value);
            
            height = h1 + (h2 - h1) * ratio;
            trend = h2 >= h1 ? 'rising' : 'falling';
            break;
        }
    }
    
    // Fallback: outside today's brackets
    if (height === null) {
        let closestP = state.predictions24h[0];
        let minDiff = Infinity;
        const nowMins = timeStrToMinutes(nowLocalTime);
        
        state.predictions24h.forEach(p => {
            const pMins = timeStrToMinutes(p.localTime);
            const diff = Math.abs(nowMins - pMins);
            if (diff < minDiff) {
                minDiff = diff;
                closestP = p;
            }
        });
        
        if (closestP) {
            height = parseFloat(closestP.value);
        }
    }
    
    if (height !== null) {
        // Adjust units for display
        const displayHeight = state.isMetric ? height : metersToFeet(height);
        const unitLabel = state.isMetric ? 'm' : 'ft';
        
        elements.currentHeight.textContent = (displayHeight >= 0 ? '+' : '') + displayHeight.toFixed(2);
        elements.currentUnit.textContent = unitLabel;
        
        // Update wave height visual
        // Normal tide range in Canada is approx -0.5m to +5.0m (range 5.5m)
        const normalized = (height + 0.5) / 5.5;
        const percent = Math.max(10, Math.min(90, Math.round(normalized * 100)));
        elements.waterLevelVisual.style.height = `${percent}%`;
        
        // Update trend badge
        elements.tideTrend.className = `tide-trend ${trend}`;
        if (trend === 'rising') {
            elements.tideTrend.innerHTML = '<i data-lucide="trending-up" class="trend-icon"></i><span id="trendText">Rising Tide</span>';
        } else {
            elements.tideTrend.innerHTML = '<i data-lucide="trending-down" class="trend-icon"></i><span id="trendText">Falling Tide</span>';
        }
        lucide.createIcons();
    }
    
    // Trigger countdown refresh
    updateTideCountdown();
}

function updateTideCountdown() {
    if (!state.selectedStation || state.predictions3Day.length === 0) return;
    
    const tzId = getCanadianTimezone(state.selectedStation.lat, state.selectedStation.lng);
    const localTimeStr = getStationLocalTime(tzId); // YYYY-MM-DD HH:MM:SS
    const localTimeMs = new Date(localTimeStr.substring(0, 19).replace(' ', 'T')).getTime();
    
    // Find next tide extreme (hilo predictions)
    let nextTide = null;
    for (let i = 0; i < state.predictions3Day.length; i++) {
        const p = state.predictions3Day[i];
        const pTimeMs = new Date(p.eventDate).getTime();
        
        if (pTimeMs > localTimeMs) {
            nextTide = p;
            break;
        }
    }
    
    if (nextTide) {
        const pTimeMs = new Date(nextTide.eventDate).getTime();
        const diffMs = pTimeMs - localTimeMs;
        
        const hrs = Math.floor(diffMs / (1000 * 60 * 60));
        const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
        const secs = Math.floor((diffMs % (1000 * 60)) / 1000);
        
        const countdownStr = `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
        elements.nextEventCountdown.textContent = countdownStr;
        
        const tideType = nextTide.type === 'H' ? 'High' : 'Low';
        const rawVal = parseFloat(nextTide.value);
        const displayVal = state.isMetric ? rawVal.toFixed(2) + ' m' : metersToFeet(rawVal).toFixed(1) + ' ft';
        
        elements.nextEventLabel.textContent = `Next Tide: ${tideType} (${displayVal})`;
        elements.nextEventTime.textContent = `at ${nextTide.localTime}`;
        elements.nextEventCard.classList.remove('hidden');
    } else {
        elements.nextEventCountdown.textContent = '--:--:--';
        elements.nextEventLabel.textContent = 'Next Tide: --';
        elements.nextEventTime.textContent = '';
    }
}

// --- Dashboard UI Drawing ---

function updateDashboardUI() {
    // 1. Recalculate live metrics (current height, countdown, trend)
    runLiveCalculations();

    // 2. Draw Distance label correctly with metric/imperial toggle
    if (state.selectedStationDistanceKm) {
        updateDistanceDisplay(state.selectedStationDistanceKm);
    }

    // 3. Draw Tide Extremes Table
    drawTideTable();
    
    // 4. Draw/Update Chart
    drawTideChart();
}

function drawTideTable() {
    if (state.predictions3Day.length === 0) {
        elements.tideTableBody.innerHTML = '<tr><td colspan="4" class="loading-cell">No predictions available.</td></tr>';
        return;
    }
    
    let html = '';
    
    state.predictions3Day.forEach(p => {
        let dayLabel = '';
        const selectedDateStr = state.currentDate;
        
        const baseDate = new Date(selectedDateStr + 'T00:00:00');
        const yesterday = new Date(baseDate); yesterday.setDate(baseDate.getDate() - 1);
        const tomorrow = new Date(baseDate); tomorrow.setDate(baseDate.getDate() + 1);
        
        const yestStr = yesterday.toISOString().split('T')[0];
        const tomStr = tomorrow.toISOString().split('T')[0];
        
        const dateStr = p.localDate;
        
        if (dateStr === selectedDateStr) {
            dayLabel = 'Today';
        } else if (dateStr === tomStr) {
            dayLabel = 'Tomorrow';
        } else if (dateStr === yestStr) {
            dayLabel = 'Yesterday';
        } else {
            const timeObj = new Date(p.eventDate);
            dayLabel = timeObj.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        }
        
        const dateSubLabel = dateStr.substring(5).replace('-', '/'); // MM/DD
        
        const badgeClass = p.type === 'H' ? 'tide-badge high' : 'tide-badge low';
        const badgeIcon = p.type === 'H' ? 'chevron-up' : 'chevron-down';
        const badgeText = p.type === 'H' ? 'HIGH' : 'LOW';
        
        const numericVal = parseFloat(p.value);
        const displayVal = state.isMetric ? numericVal : metersToFeet(numericVal);
        const heightClass = p.type === 'H' ? 'height-cell high' : 'height-cell low';
        const unitSymbol = state.isMetric ? 'm' : 'ft';
        
        const rowClass = dateStr === selectedDateStr ? 'row-today' : '';
        
        html += `
            <tr class="${rowClass}">
                <td class="day-cell">${dayLabel} <span class="date-muted">${dateSubLabel}</span></td>
                <td>
                    <span class="${badgeClass}">
                        <i data-lucide="${badgeIcon}"></i>
                        ${badgeText}
                    </span>
                </td>
                <td><strong>${p.localTime}</strong></td>
                <td class="${heightClass}">${displayVal.toFixed(2)} ${unitSymbol}</td>
            </tr>
        `;
    });
    
    elements.tideTableBody.innerHTML = html;
    lucide.createIcons();
}

function drawTideChart() {
    if (state.predictions24h.length === 0) return;
    
    const labels = [];
    const heights = [];
    
    state.predictions24h.forEach(p => {
        labels.push(p.localTime);
        const val = parseFloat(p.value);
        heights.push(state.isMetric ? val : metersToFeet(val));
    });
    
    // Find current time index in chart predictions
    const tzId = getCanadianTimezone(state.selectedStation.lat, state.selectedStation.lng);
    const localTimeStr = getStationLocalTime(tzId); // YYYY-MM-DD HH:MM:SS
    const nowTimeStr = localTimeStr.substring(11, 16);
    
    let currentIdx = null;
    let minDiff = Infinity;
    
    state.predictions24h.forEach((p, idx) => {
        const tP = timeStrToMinutes(p.localTime);
        const tNow = timeStrToMinutes(nowTimeStr);
        const diff = Math.abs(tNow - tP);
        if (diff < minDiff) {
            minDiff = diff;
            currentIdx = idx;
        }
    });
    
    const isShowingToday = (localTimeStr.substring(0, 10) === state.currentDate);
    const chartCursorValue = isShowingToday ? labels[currentIdx] : null;
    
    if (state.chartInstance) {
        state.chartInstance.destroy();
    }
    
    // Chart.js vertical cursor line plugin
    const verticalLinePlugin = {
        id: 'verticalCursorPlugin',
        afterDraw: (chart) => {
            const cursorVal = chart.config.options.plugins.verticalCursor?.value;
            if (cursorVal) {
                const xAxis = chart.scales.x;
                const yAxis = chart.scales.y;
                const xPos = xAxis.getPixelForValue(cursorVal);
                
                if (xPos >= xAxis.left && xPos <= xAxis.right) {
                    const ctx = chart.ctx;
                    ctx.save();
                    
                    ctx.beginPath();
                    ctx.moveTo(xPos, yAxis.top);
                    ctx.lineTo(xPos, yAxis.bottom);
                    ctx.lineWidth = 1.5;
                    ctx.strokeStyle = '#fbbf24'; // color-high-tide (gold)
                    ctx.setLineDash([4, 4]);
                    ctx.stroke();
                    
                    const meta = chart.getDatasetMeta(0);
                    const index = chart.data.labels.indexOf(cursorVal);
                    if (index !== -1 && meta.data[index]) {
                        const yPos = meta.data[index].y;
                        ctx.beginPath();
                        ctx.arc(xPos, yPos, 6, 0, 2 * Math.PI);
                        ctx.fillStyle = '#fbbf24';
                        ctx.strokeStyle = '#030712';
                        ctx.lineWidth = 2;
                        ctx.fill();
                        ctx.stroke();
                    }
                    ctx.restore();
                }
            }
        }
    };
    
    const primaryColor = '#06b6d4';
    const primaryGridColor = 'rgba(255, 255, 255, 0.05)';
    const textMuted = '#64748b';
    
    const ctx = elements.tideChart.getContext('2d');
    
    const fillGradient = ctx.createLinearGradient(0, 0, 0, 250);
    fillGradient.addColorStop(0, 'rgba(6, 182, 212, 0.25)');
    fillGradient.addColorStop(1, 'rgba(6, 182, 212, 0.00)');
    
    state.chartInstance = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Tide Height',
                data: heights,
                borderColor: primaryColor,
                borderWidth: 2.5,
                fill: true,
                backgroundColor: fillGradient,
                tension: 0.4,
                pointRadius: 0,
                pointHitRadius: 10
            }]
        },
        plugins: [verticalLinePlugin],
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                intersect: false,
                mode: 'index'
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: 'rgba(15, 23, 42, 0.9)',
                    titleColor: '#fff',
                    bodyColor: '#e2e8f0',
                    borderColor: 'rgba(255, 255, 255, 0.1)',
                    borderWidth: 1,
                    cornerRadius: 8,
                    displayColors: false,
                    callbacks: {
                        label: function(context) {
                            return `Tide Level: ${context.parsed.y.toFixed(2)} ${state.isMetric ? 'm' : 'ft'}`;
                        }
                    }
                },
                verticalCursor: { value: chartCursorValue }
            },
            scales: {
                x: {
                    grid: {
                        color: primaryGridColor,
                        drawTicks: false
                    },
                    ticks: {
                        color: textMuted,
                        font: {
                            family: 'Inter',
                            size: 10
                        },
                        // Only draw tick lines for every 3 hours (every 12th index since resolution is 15 minutes)
                        callback: function(val, index) {
                            return index % 12 === 0 ? this.getLabelForValue(val) : '';
                        },
                        maxRotation: 0
                    }
                },
                y: {
                    grid: {
                        color: primaryGridColor,
                        drawTicks: false
                    },
                    ticks: {
                        color: textMuted,
                        font: {
                            family: 'Inter',
                            size: 10
                        },
                        callback: function(val) {
                            return val.toFixed(1) + (state.isMetric ? 'm' : '\'');
                        }
                    }
                }
            }
        }
    });
}

// --- Helper Functions ---

function metersToFeet(meters) {
    return meters * 3.28084;
}

function timeStrToMinutes(timeStr) {
    const parts = timeStr.split(':');
    return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}

// Helper to convert UTC string to local date and time strings
function formatUtcToLocal(utcStr, ianaTimezone) {
    try {
        const date = new Date(utcStr);
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: ianaTimezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });
        
        const parts = formatter.formatToParts(date);
        const map = {};
        parts.forEach(p => map[p.type] = p.value);
        
        const localDate = `${map.year}-${map.month}-${map.day}`;
        const localTime = `${map.hour}:${map.minute}`;
        
        return { localDate, localTime };
    } catch (e) {
        // Fallback: UTC slicing
        const localDate = utcStr.substring(0, 10);
        const localTime = utcStr.substring(11, 16);
        return { localDate, localTime };
    }
}

// Custom parser to format station current time using Intl DateTimeFormat
function getStationLocalTime(ianaTimezone) {
    const now = new Date();
    try {
        const formatter = new Intl.DateTimeFormat('en-US', {
            timeZone: ianaTimezone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });
        const parts = formatter.formatToParts(now);
        const map = {};
        parts.forEach(p => map[p.type] = p.value);
        return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
    } catch (e) {
        return now.toISOString().replace('T', ' ').substring(0, 19);
    }
}
