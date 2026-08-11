import React, { useState, useCallback } from 'react';
import { toast, ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import './UserLookup.css';

interface UserData {
  [key: string]: string | string[] | undefined;
  sourceFile?: string;
}

export default function UserLookup() {
  const [searchInput, setSearchInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [results, setResults] = useState<UserData[]>([]);
  const [error, setError] = useState('');
  const [sqlFiles, setSqlFiles] = useState<Array<{ name: string; content: string }>>([]);
  const [isDragActive, setIsDragActive] = useState(false);
  const [totalFound, setTotalFound] = useState(0);
  const [adminLevelFilter, setAdminLevelFilter] = useState<string>('all');
  const [crackingHash, setCrackingHash] = useState<string | null>(null);
  const [crackedPasswords, setCrackedPasswords] = useState<Record<string, string>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [currentZipFile, setCurrentZipFile] = useState<string | null>(null);
  const [availableWordlists, setAvailableWordlists] = useState<Array<{ name: string; tempPath: string; size: number }>>([]);
  const [selectedWordlist, setSelectedWordlist] = useState<string | null>(null);
  const [streamingWordlist, setStreamingWordlist] = useState(false);
  const [tempWordlistPath, setTempWordlistPath] = useState<string | null>(null);
  const logsEndRef = React.useRef<HTMLDivElement>(null);
  const crackingProcessRef = React.useRef<any>(null);

  // Auto-scroll logs to bottom
  React.useEffect(() => {
    if (logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs]);

  // Listen for real-time logs from Electron
  React.useEffect(() => {
    const handleCrackLog = (message: unknown) => {
      setLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${String(message)}`]);
    };

    const unsubscribe = window.electron.ipcRenderer.on('crack-log', handleCrackLog);

    return unsubscribe;
  }, []);

  const extractHashes = useCallback((text: string): string[] => {
    const hashes: Set<string> = new Set();

    // MD5, SHA1, SHA256, SHA512
    const hashPattern = /[A-Fa-f0-9]{32,128}/g;
    const hashMatches = text.match(hashPattern);
    if (hashMatches) {
      hashMatches.forEach(h => hashes.add(h));
    }

    // Bcrypt hashes
    const bcryptPattern = /\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g;
    const bcryptMatches = text.match(bcryptPattern);
    if (bcryptMatches) {
      bcryptMatches.forEach(h => hashes.add(h));
    }

    return Array.from(hashes);
  }, []);

  const extractDiscordIds = useCallback((text: string): string[] => {
    const discord: Set<string> = new Set();

    // Discord User IDs (17-19 digits)
    const idPattern = /\d{17,19}/g;
    const idMatches = text.match(idPattern);
    if (idMatches) {
      idMatches.forEach(id => discord.add(id));
    }

    // Discord tags (username#0000)
    const tagPattern = /[A-Za-z0-9_\.]{3,32}#[0-9]{4}/g;
    const tagMatches = text.match(tagPattern);
    if (tagMatches) {
      tagMatches.forEach(tag => discord.add(tag));
    }

    return Array.from(discord);
  }, []);

  const searchInUsers = useCallback(
    (query: string, content: string, adminFilter: string, sourceFile: string): UserData[] => {
      const queryLower = query.toLowerCase();
      const foundResults: UserData[] = [];

      // Find all INSERT INTO `users` sections with VALUES
      const insertPattern = /INSERT INTO `users`[^;]*?VALUES\s*\n([\s\S]*?);/gi;
      let insertMatch;

      while ((insertMatch = insertPattern.exec(content)) !== null) {
        const valuesSection = insertMatch[1];

        // Split by ),\n( to get individual rows
        const rows = valuesSection.split(/\),\s*\n\(/);

        for (let i = 0; i < rows.length; i++) {
          let row = rows[i];
          
          // Clean up first and last row
          if (i === 0) row = row.replace(/^\(/, '');
          if (i === rows.length - 1) row = row.replace(/\)$/, '');

          // Quick check - does this row contain our query?
          const rowLower = row.toLowerCase();
          // For partial username matching, check if any part of the row contains the query
          const hasQuery = rowLower.includes(queryLower) || row.includes(query);

          if (!hasQuery) continue;

          // Now parse the row to extract specific fields
          // We'll use a regex to extract the username (2nd field) and discord_id
          const usernameMatch = row.match(/^[^,]*,\s*'([^']+)'/);
          const username = usernameMatch ? usernameMatch[1] : 'Unknown';

          // Extract other fields with careful regex
          const emailMatch = row.match(/,\s*'([^']*@[^']*)'/);
          const email = emailMatch ? emailMatch[1] : 'N/A';
          
          // IP is around the 9th field, look for IP pattern
          const ipMatch = row.match(/,\s*'(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})'/);
          const ip = ipMatch ? ipMatch[1] : 'N/A';
          
          // Registration date (timestamp format)
          const dateMatch = row.match(/',\s*'(\d{4}-\d{2}-\d{2}[^']*)/);
          const regdate = dateMatch ? dateMatch[1] : 'N/A';

          // Find discord_id
          const discordMatches = row.match(/'(\d{15,20})'/g);
          const discordId = discordMatches && discordMatches.length > 0 
            ? discordMatches[discordMatches.length - 1].replace(/'/g, '')
            : 'None';

          // Extract admin level and admin name (fields around position 30-32 in the SQL)
          // adminlevel is field 31, adminname is field 32
          const values = [];
          let currentValue = '';
          let inQuote = false;
          let quoteChar = '';
          
          for (let j = 0; j < row.length; j++) {
            const char = row[j];
            
            if ((char === "'" || char === '"') && (j === 0 || row[j-1] !== '\\')) {
              if (!inQuote) {
                inQuote = true;
                quoteChar = char;
                continue;
              } else if (char === quoteChar) {
                inQuote = false;
                quoteChar = '';
                continue;
              }
            }
            
            if (char === ',' && !inQuote) {
              values.push(currentValue.trim());
              currentValue = '';
              continue;
            }
            
            currentValue += char;
          }
          if (currentValue) values.push(currentValue.trim());

          const adminLevel = values[30] || '0';
          const adminName = values[31] ? values[31].replace(/^['"]|['"]$/g, '') : 'None';

          // Check if query matches ANY of these fields (including admin level)
          const isUsernameMatch = username.toLowerCase().includes(queryLower);
          const isEmailMatch = email.toLowerCase().includes(queryLower);
          const isIpMatch = ip.includes(query);
          const isDiscordMatch = discordId !== 'None' && discordId.includes(query);
          const isAdminNameMatch = adminName.toLowerCase().includes(queryLower);
          const isAdminLevelMatch = adminLevel.includes(query);

          if (!isUsernameMatch && !isEmailMatch && !isIpMatch && !isDiscordMatch && !isAdminNameMatch && !isAdminLevelMatch) continue;

          // Apply admin level filter
          if (adminFilter !== 'all') {
            if (adminFilter === '0' && adminLevel !== '0') continue;
            if (adminFilter === '1+' && (adminLevel === '0' || adminLevel === 'None')) continue;
            if (adminFilter === '5+' && parseInt(adminLevel) < 5) continue;
            if (adminFilter === '7' && adminLevel !== '7') continue;
          }

          // Extract hashes and all discord IDs from raw data
          const hashes = extractHashes(row);
          const discordIds = extractDiscordIds(row);

          // Create user data object
          const userData: UserData = {
            username: username,
            email: email,
            ip: ip,
            registrationDate: regdate,
            discordId: discordId,
            adminLevel: adminLevel,
            adminName: adminName,
            hashes:
              hashes.length > 0 ? hashes : ['No hashes found'],
            discordIds:
              discordIds.length > 0 ? discordIds : ['No Discord IDs found'],
            rawData: row.substring(0, 200) + '...',
            sourceFile: sourceFile,
          };

          foundResults.push(userData);
        }
      }

      return foundResults;
    },
    [extractHashes, extractDiscordIds]
  );

  const handleDrag = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setIsDragActive(true);
    } else if (e.type === 'dragleave') {
      setIsDragActive(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragActive(false);

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      setIsLoadingFiles(true);
      const newFiles: Array<{ name: string; content: string }> = [];
      let filesProcessed = 0;
      let totalToProcess = 0;

      // Count total files to process
      for (let i = 0; i < files.length; i++) {
        const fileName = files[i].name.toLowerCase();
        if (fileName.endsWith('.sql') || fileName.endsWith('.zip')) {
          totalToProcess++;
        }
      }

      const processFile = async (file: File) => {
        const fileName = file.name.toLowerCase();
        
        // Handle ZIP files with streaming reader
        if (fileName.endsWith('.zip')) {
          try {
            console.log('[Drop] Processing ZIP:', file.name);
            
            // Read the file as ArrayBuffer and save to temp location
            const arrayBuffer = await file.arrayBuffer();
            const uint8Array = new Uint8Array(arrayBuffer);
            
            // Create a temp file path in the app temp directory
            const tempFileName = `zip-${Date.now()}-${Math.random().toString(36).substr(2, 9)}.zip`;
            
            // Use Electron to save the file and process it
            const tempFilePath = await window.electron.ipcRenderer.invoke('save-temp-zip', {
              fileName: tempFileName,
              data: Array.from(uint8Array)
            });
            
            if (!tempFilePath) {
              setError(`Failed to save temporary ZIP file: ${file.name}`);
              filesProcessed++;
              return;
            }
            
            const result = await window.electron.ipcRenderer.invoke('extract-archive', tempFilePath);
            
            if (result.success) {
              // Add files with their full paths from the ZIP
              newFiles.push(...result.files.map((f: any) => ({
                name: `${file.name}/${f.name}`,
                content: f.content
              })));
              setError('');
              console.log(`[Drop] Streamed ${result.files.length} SQL file(s) from ${file.name}`);
              
              // Store ZIP path for wordlist lookup
              setCurrentZipFile(tempFilePath);
              
              // Try to find wordlists in the ZIP
              try {
                const wordlistResult = await window.electron.ipcRenderer.invoke('find-wordlists-in-zip', tempFilePath);
                if (wordlistResult.success && wordlistResult.wordlists.length > 0) {
                  setAvailableWordlists(wordlistResult.wordlists);
                  setSelectedWordlist(wordlistResult.wordlists[0].tempPath);
                  console.log(`[Drop] Found ${wordlistResult.wordlists.length} wordlist(s) in ZIP`);
                  toast.info(`Found ${wordlistResult.wordlists.length} wordlist file(s) in ZIP`, {
                    autoClose: 3000,
                    hideProgressBar: false,
                  });
                }
              } catch (wlErr) {
                console.error('[Drop] Error finding wordlists:', wlErr);
              }
            } else {
              setError(`Failed to read ZIP "${file.name}": ${result.error}`);
            }
          } catch (err) {
            setError(`Error processing ZIP file "${file.name}": ${String(err)}`);
            console.error('[Drop] ZIP processing error:', err);
          }
          filesProcessed++;
          return;
        }

        // Handle SQL files (existing logic)
        if (!fileName.endsWith('.sql')) {
          setError(`File "${file.name}" is not a .sql or .zip file. Only SQL and ZIP files are accepted.`);
          filesProcessed++;
          return;
        }

        const reader = new FileReader();
        reader.onload = (event) => {
          if (event.target?.result) {
            const content = event.target.result as string;
            newFiles.push({ name: file.name, content });
            setError('');
          }
          filesProcessed++;
        };
        reader.onerror = () => {
          filesProcessed++;
          setError(`Failed to read file "${file.name}"`);
        };
        reader.readAsText(file);
      };

      // Process all files
      for (let i = 0; i < files.length; i++) {
        processFile(files[i]);
      }

      // Check completion
      const checkCompletion = setInterval(() => {
        if (filesProcessed === totalToProcess) {
          clearInterval(checkCompletion);
          
          if (newFiles.length > 0) {
            setSqlFiles(prev => [...prev, ...newFiles]);
            setResults([]);
            setTotalFound(0);
            setIsLoadingFiles(false);
            console.log('Files loaded:', newFiles.map(f => f.name).join(', '));
            toast.success(`${newFiles.length} file${newFiles.length !== 1 ? 's' : ''} loaded successfully`, {
              autoClose: 2500,
              hideProgressBar: false,
            });
          } else {
            setIsLoadingFiles(false);
          }
        }
      }, 100);
    }
  }, []);

  const handleSearch = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!searchInput.trim()) {
        setError('Please enter username, email, IP, or Discord ID');
        return;
      }

      if (sqlFiles.length === 0) {
        setError('Please drop SQL file(s) first');
        return;
      }

      setLoading(true);
      setError('');
      setResults([]);
      setTotalFound(0);

      try {
        await new Promise(resolve => setTimeout(resolve, 300));

        let allResults: UserData[] = [];
        
        // Search through all SQL files
        for (const sqlFile of sqlFiles) {
          const searchResults = searchInUsers(searchInput.trim(), sqlFile.content, adminLevelFilter, sqlFile.name);
          allResults = [...allResults, ...searchResults];
        }

        if (allResults.length > 0) {
          setResults(allResults);
          setTotalFound(allResults.length);
          toast.success(`${allResults.length} user${allResults.length !== 1 ? 's' : ''} found`, {
            autoClose: 2500,
            hideProgressBar: false,
          });
        } else {
          setError(`User "${searchInput}" not found in any database`);
          setTotalFound(0);
          toast.error(`No users found matching "${searchInput}"`, {
            autoClose: 2500,
            hideProgressBar: false,
          });
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Failed to search database'
        );
        setResults([]);
        setTotalFound(0);
      } finally {
        setLoading(false);
      }
    },
    [searchInput, sqlFiles, searchInUsers, adminLevelFilter]
  );

  const handleClear = useCallback(() => {
    setSearchInput('');
    setResults([]);
    setError('');
    setTotalFound(0);
  }, []);

  const handleCancelCrack = useCallback(async () => {
    setCrackingHash(null);
    // Try to terminate the process on the main thread
    try {
      await window.electron.ipcRenderer.invoke('cancel-crack');
    } catch (err) {
      console.error('Error canceling crack:', err);
    }
  }, []);

  const handleRemoveFile = useCallback((index?: number) => {
    if (index !== undefined) {
      setSqlFiles(prev => prev.filter((_, i) => i !== index));
    } else {
      setSqlFiles([]);
    }
    setError('');
    setSearchInput('');
    setResults([]);
    setTotalFound(0);
  }, []);

  const handleShowPaths = useCallback(async () => {
    try {
      const result = await window.electron.ipcRenderer.invoke('find-local-wordlists');
      if (result.success) {
        let message = '📍 System Paths:\n\n';
        message += `📂 Data Dir: ${result.paths.dataDir}\n`;
        message += `📂 Hashcat Dir: ${result.paths.hashcatDir}\n`;
        message += `📂 App Exe Path: ${result.paths.appExePath}\n`;
        message += `📂 Electron Path: ${result.paths.electronPath}\n`;
        message += `📂 Working Dir: ${result.paths.cwd}\n\n`;
        message += `📋 Found ${result.wordlists.length} Wordlist(s):\n`;
        result.wordlists.forEach((wl: any) => {
          const sizeMB = (wl.size / 1024 / 1024).toFixed(2);
          const location = wl.location ? ` [${wl.location}]` : '';
          message += `  • ${wl.name}${location} (${sizeMB} MB)\n    📍 ${wl.path}\n`;
        });
        toast.info(message, {
          autoClose: 10000,
          hideProgressBar: false,
        });
        console.log(message);
      } else {
        toast.error(`Error: ${result.error}`, {
          autoClose: 3000,
          hideProgressBar: false,
        });
      }
    } catch (err) {
      toast.error(`Error fetching paths: ${String(err)}`, {
        autoClose: 3000,
        hideProgressBar: false,
      });
    }
  }, []);

  const handleCrackPassword = useCallback(async (hash: string) => {
    setCrackingHash(hash);
    setLogs([]);
    setTempWordlistPath(null);
    
    const addLog = (message: string) => {
      setLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${message}`]);
    };

    addLog('Starting password crack...');
    
    try {
      addLog(`Hash: ${hash.substring(0, 20)}...`);
      
      let wordlistPath: string | undefined;
      
      // If a ZIP with wordlist is available, stream it first
      if (currentZipFile && selectedWordlist) {
        addLog('Streaming wordlist from ZIP...');
        setStreamingWordlist(true);
        
        try {
          const streamResult = await window.electron.ipcRenderer.invoke('stream-wordlist-from-zip', currentZipFile, selectedWordlist);
          
          if (streamResult.success) {
            wordlistPath = streamResult.tempFilePath as string;
            setTempWordlistPath(wordlistPath);
            addLog(`Wordlist streamed to temp: ${selectedWordlist}`);
          } else {
            addLog(`Warning: Could not stream wordlist - ${streamResult.error}`);
            addLog('Using default wordlist instead...');
          }
        } catch (err) {
          addLog(`Warning: Failed to stream wordlist - using default`);
          console.error('Wordlist stream error:', err);
        } finally {
          setStreamingWordlist(false);
        }
      }
      
      addLog('Sending to hashcat...');
      
      // Use Electron IPC to call hashcat with optional custom wordlist
      const result = await window.electron.ipcRenderer.invoke('crack-password', hash, wordlistPath);
      
      if (result.success) {
        addLog(`SUCCESS! Password found: ${result.password}`);
        addLog(`Time taken: ${result.duration}s`);
        setCrackedPasswords(prev => ({
          ...prev,
          [hash]: result.password
        }));
        toast.success(`Password cracked: ${result.password}`, {
          autoClose: 4000,
          hideProgressBar: false,
        });
      } else {
        addLog(`FAILED: ${result.error}`);
        addLog(`Time taken: ${result.duration}s`);
        setCrackedPasswords(prev => ({
          ...prev,
          [hash]: 'Failed to crack'
        }));
        toast.error(`Failed to crack password`, {
          autoClose: 2500,
          hideProgressBar: false,
        });
      }
      
      // Cleanup temp wordlist
      if (wordlistPath) {
        try {
          await window.electron.ipcRenderer.invoke('cleanup-temp-wordlist', wordlistPath);
          setTempWordlistPath(null);
        } catch (err) {
          console.error('Cleanup error:', err);
        }
      }
    } catch (err) {
      addLog(`ERROR: ${String(err)}`);
      console.error('Crack error:', err);
      setCrackedPasswords(prev => ({
        ...prev,
        [hash]: 'Error occurred'
      }));
      toast.error(`Error during cracking: ${String(err)}`, {
        autoClose: 2500,
        hideProgressBar: false,
      });
    } finally {
      setCrackingHash(null);
      addLog('Crack process completed');
    }
  }, [currentZipFile, selectedWordlist]);

  return (
    <div className="container">
      <div className="header">
        <h1 className="title">PASSWORD CRACKER</h1>
        <p className="subtitle">Search by username, email, IP, Discord ID, or admin name</p>
      </div>

      <div className="main-layout">
        {/* Left Panel - Search */}
        <div className="left-panel">
          {/* Files List - appears when files are loaded */}
          {sqlFiles.length > 0 && (
            <div className="files-list-header">
              <div className="files-header">
                <i className="fas fa-database file-icon"></i>
                <span className="file-count">{sqlFiles.length} database{sqlFiles.length !== 1 ? 's' : ''} loaded</span>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={handleShowPaths}
                  title="Show system paths and available wordlists"
                  style={{ marginLeft: 'auto', padding: '4px 8px', fontSize: '12px' }}
                >
                  <i className="fas fa-info-circle"></i> Paths
                </button>
              </div>
              <div className="files-items">
                {sqlFiles.map((file, idx) => (
                  <div key={idx} className="file-item">
                    <span className="file-name">{file.name}</span>
                    <button
                      type="button"
                      className="remove-file-btn"
                      onClick={() => handleRemoveFile(idx)}
                      title="Remove this file"
                    >
                      <i className="fas fa-times"></i>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {sqlFiles.length > 0 && (
            <form onSubmit={handleSearch} className="form">
              <div className="filter-group">
                <label className="filter-label">Admin Level Filter</label>
                <select 
                  className="filter-select"
                  value={adminLevelFilter}
                  onChange={(e) => setAdminLevelFilter(e.target.value)}
                  disabled={loading}
                >
                  <option value="all">All Users</option>
                  <option value="0">Players Only (Level 0)</option>
                  <option value="1+">Admins Only (Level 1+)</option>
                  <option value="5+">Senior Admins (Level 5+)</option>
                  <option value="7">Head Admins (Level 7)</option>
                </select>
              </div>
              <div className="input-group-with-btn">
                <input
                  type="text"
                  className="input"
                  placeholder="Username, Email, IP, Discord ID, Admin Level/Name..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  disabled={loading}
                  autoFocus
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={loading}
                >
                  {loading ? 'SEARCHING...' : 'SEARCH'}
                </button>
              </div>
            </form>
          )}

          {sqlFiles.length === 0 && (
              <div
                className={`drop-zone-inline ${isDragActive ? 'active' : ''}`}
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onDrop={handleDrop}
              >
                <div className="drop-content-inline">
                  <i className="fas fa-cloud-upload-alt drop-icon"></i>
                  <span className="drop-text">Drag & drop SQL or ZIP file(s) here</span>
                </div>
              </div>
          )}

          {/* Direct Crack Panel */}
          <div className="direct-crack-panel">
            <div className="panel-label">
              <label className="filter-label">Direct Hash Cracking</label>
            </div>
            {availableWordlists.length > 0 && (
              <div className="wordlist-selector">
                <label className="filter-label">Available Wordlists</label>
                <select 
                  className="filter-select"
                  value={selectedWordlist || ''}
                  onChange={(e) => setSelectedWordlist(e.target.value)}
                  disabled={streamingWordlist || crackingHash !== null}
                  title="Select a wordlist from the ZIP file"
                >
                  {availableWordlists.map((wl, idx) => (
                    <option key={idx} value={wl.tempPath}>
                      {wl.name} ({(wl.size / 1024 / 1024).toFixed(2)} MB)
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="input-group-with-btn">
              <input
                type="text"
                className="input"
                placeholder="Paste hash here to crack directly..."
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                }}
                disabled={crackingHash !== null}
              />
              <button
                className="btn btn-crack-direct"
                onClick={() => {
                  const hash = searchInput.trim();
                  const isBcrypt = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/.test(hash);
                  const isHex = /^[A-Fa-f0-9]{32}$|^[A-Fa-f0-9]{40}$|^[A-Fa-f0-9]{64}$|^[A-Fa-f0-9]{128}$/.test(hash);
                  if ((isBcrypt || isHex) && hash) {
                    handleCrackPassword(hash);
                  }
                }}
                disabled={crackingHash !== null || (searchInput.length < 32 && !/^\$2[aby]\$/.test(searchInput))}
                title="Crack this hash (MD5/SHA-1/SHA-256/SHA-512 or bcrypt)"
              >
                {crackingHash === searchInput.trim() ? (
                  <>
                    <i className="fas fa-spinner fa-spin"></i>
                    <span>CRACKING...</span>
                  </>
                ) : (
                  <>
                    <i className="fas fa-hammer"></i>
                    <span>CRACK HASH</span>
                  </>
                )}
              </button>
            </div>
            {searchInput.length >= 32 && (
              <div className="hash-type-info">
                <span className="hash-length">Length: {searchInput.length}</span>
                <span className="hash-type">
                  Type: {
                    /^\$2[aby]\$/.test(searchInput) ? 'bcrypt (Very Strong)' :
                    searchInput.length === 32 ? 'MD5' :
                    searchInput.length === 40 ? 'SHA-1' :
                    searchInput.length === 64 ? 'SHA-256' :
                    searchInput.length === 128 ? 'SHA-512 / Whirlpool' :
                    'Unknown'
                  }
                </span>
              </div>
            )}
            {crackedPasswords[searchInput.trim()] && (
              <div className="direct-crack-result">
                <div className={`result-value-container ${crackedPasswords[searchInput.trim()] === 'Failed to crack' || crackedPasswords[searchInput.trim()] === 'Error occurred' ? 'error' : 'success'}`}>
                  <span className="result-value">
                    {crackedPasswords[searchInput.trim()]}
                  </span>
                  {crackedPasswords[searchInput.trim()] !== 'Failed to crack' && crackedPasswords[searchInput.trim()] !== 'Error occurred' && (
                    <button
                      className="copy-result-btn"
                      onClick={() => {
                        navigator.clipboard.writeText(crackedPasswords[searchInput.trim()]);
                        toast.success('Password copied to clipboard', {
                          autoClose: 2000,
                          hideProgressBar: false,
                        });
                      }}
                      title="Copy to clipboard"
                    >
                      <i className="fas fa-copy"></i>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Permanent Logs Panel */}
          <div className="logs-panel logs-panel-permanent">
            <div className="logs-header">
              <h4 className="logs-title">
                <i className="fas fa-terminal"></i> Logs
              </h4>
              <button
                type="button"
                className="btn-icon"
                onClick={() => setLogs([])}
                title="Clear logs"
              >
                <i className="fas fa-trash"></i>
              </button>
            </div>
            <div className="logs-content">
              {logs.length === 0 ? (
                <div className="logs-empty">
                  <p>Logs will appear here during password cracking...</p>
                </div>
              ) : (
                <>
                  {logs.map((log, idx) => (
                    <div key={idx} className="log-line">
                      {log}
                    </div>
                  ))}
                  <div ref={logsEndRef} />
                </>
              )}
            </div>
          </div>

          {error && (
            <div className="error-message">
              <span className="error-icon">
                <i className="fas fa-exclamation-circle"></i>
              </span>
              {error}
            </div>
          )}
        </div>

        {/* Right Panel - Results */}
        <div className="right-panel">
          {totalFound > 0 && (
            <>
              <div className="results-header">
                <span className="results-count">
                  <i className="fas fa-check-circle"></i> {totalFound} result
                  {totalFound !== 1 ? 's' : ''} found
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleClear}
                >
                  CLEAR
                </button>
              </div>

              <div className="results-container">
                {results.map((result, idx) => (
                  <div key={idx} className="result-card">
                    <div className="result-section">
                      <div className="result-header">
                        <h3 className="result-title">
                          <i className="fas fa-user"></i> {result.username}
                        </h3>
                        {result.sourceFile && (
                          <span className="source-file-badge">
                            <i className="fas fa-database"></i>
                            {result.sourceFile}
                          </span>
                        )}
                      </div>

                      <div className="result-info">
                        <div className="info-row">
                          <span className="info-label">Email</span>
                          <span className="info-value">{result.email}</span>
                        </div>
                        <div className="info-row">
                          <span className="info-label">IP Address</span>
                          <span className="info-value">{result.ip}</span>
                        </div>
                        <div className="info-row">
                          <span className="info-label">Registration</span>
                          <span className="info-value">
                            {result.registrationDate}
                          </span>
                        </div>
                        <div className="info-row">
                          <span className="info-label">Discord ID</span>
                          <span className="info-value">{result.discordId}</span>
                        </div>
                        <div className="info-row">
                          <span className="info-label">Admin Level</span>
                          <span className="info-value">{result.adminLevel}</span>
                        </div>
                        <div className="info-row">
                          <span className="info-label">Admin Name</span>
                          <span className="info-value">{result.adminName}</span>
                        </div>
                      </div>

                      {Array.isArray(result.hashes) &&
                        result.hashes.length > 0 && (
                          <div className="hashes-section">
                            <h4 className="section-title">
                              <i className="fas fa-key"></i> Password Hashes
                            </h4>
                            <div className="hash-list">
                              {result.hashes.map((hash, hashIdx) => (
                                <div key={hashIdx} className="hash-item">
                                  <i className="fas fa-lock"></i>
                                  <span className="hash-text">
                                    {String(hash)}
                                  </span>
                                  <button
                                    className="copy-btn"
                                    onClick={() => {
                                      navigator.clipboard.writeText(
                                        String(hash)
                                      );
                                      toast.success('Hash copied to clipboard', {
                                        autoClose: 2000,
                                        hideProgressBar: false,
                                      });
                                    }}
                                    title="Copy to clipboard"
                                  >
                                    <i className="fas fa-copy"></i>
                                  </button>
                                  <button
                                    className="crack-btn"
                                    onClick={() => handleCrackPassword(String(hash))}
                                    disabled={crackingHash === String(hash)}
                                    title="Crack password (requires wordlist: rockyou.txt)"
                                  >
                                    {crackingHash === String(hash) ? (
                                      <>
                                        <i className="fas fa-spinner fa-spin"></i>
                                        <span>CRACKING...</span>
                                      </>
                                    ) : (
                                      <>
                                        <i className="fas fa-hammer"></i>
                                        <span>CRACK</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              ))}
                            </div>
                            {Array.isArray(result.hashes) && Object.keys(crackedPasswords).some(h => 
                              result.hashes?.includes(h)
                            ) && (
                              <div className="cracked-section">
                                <h5 className="cracked-title">
                                  <i className="fas fa-unlock"></i> Cracked Passwords
                                </h5>
                                {result.hashes?.map((hash, idx) => {
                                  const hashStr = String(hash);
                                  if (crackedPasswords[hashStr]) {
                                    const isSuccess = crackedPasswords[hashStr] !== 'Failed to crack' && crackedPasswords[hashStr] !== 'Error occurred';
                                    return (
                                      <div key={idx} className={`cracked-item ${isSuccess ? 'success' : 'failed'}`}>
                                        <span className="cracked-password">
                                          {crackedPasswords[hashStr]}
                                        </span>
                                        {isSuccess && (
                                          <button
                                            className="copy-cracked-btn"
                                            onClick={() => {
                                              navigator.clipboard.writeText(crackedPasswords[hashStr]);
                                              toast.success('Password copied to clipboard', {
                                                autoClose: 2000,
                                                hideProgressBar: false,
                                              });
                                            }}
                                            title="Copy to clipboard"
                                          >
                                            <i className="fas fa-copy"></i>
                                          </button>
                                        )}
                                      </div>
                                    );
                                  }
                                  return null;
                                })}
                              </div>
                            )}
                          </div>
                        )}

                      {Array.isArray(result.discordIds) &&
                        result.discordIds.length > 0 && (
                          <div className="discord-section">
                            <h4 className="section-title">
                              <i className="fab fa-discord"></i> Discord IDs
                            </h4>
                            <div className="discord-list">
                              {result.discordIds.map((discord, discordIdx) => (
                                <div key={discordIdx} className="discord-item">
                                  {String(discord)}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {totalFound === 0 && !loading && (
            <div className="empty-results">
              <i className="fas fa-inbox empty-icon"></i>
              <p>No results to display</p>
            </div>
          )}
        </div>
      </div>

      {/* Loading Modal */}
      {(loading || isLoadingFiles || crackingHash !== null) && (
        <div className="loading-overlay">
          <div className="loading-modal">
            <div className="spinner-container">
              <div className="spinner"></div>
              <p className="spinner-text">
                {isLoadingFiles ? 'Loading database files...' : crackingHash !== null ? 'Cracking password...' : 'Searching...'}
              </p>
              {crackingHash && (
                <p className="hash-cracking-info">
                  Hash: {crackingHash.substring(0, 40)}...
                </p>
              )}
            </div>
            {crackingHash && (
              <button className="btn btn-cancel-crack" onClick={handleCancelCrack}>
                <i className="fas fa-times"></i>
                <span>CANCEL</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Toast Notifications */}
      <ToastContainer
        position="bottom-right"
        autoClose={2500}
        hideProgressBar={false}
        newestOnTop={true}
        closeOnClick
        rtl={false}
        pauseOnFocusLoss
        draggable
        pauseOnHover
        theme="dark"
      />
    </div>
  );
}
