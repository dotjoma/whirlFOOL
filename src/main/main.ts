/* eslint global-require: off, no-console: off, promise/always-return: off */

/**
 * This module executes inside of electron's main process. You can start
 * electron renderer process from here and communicate with the other processes
 * through IPC.
 *
 * When running `npm run build` or `npm run build:main`, this file is compiled to
 * `./src/main.js` using webpack. This gives us some performance wins.
 */
import path from 'path';
import { app, BrowserWindow, shell, ipcMain } from 'electron';
import { autoUpdater } from 'electron-updater';
import log from 'electron-log';
import { spawn } from 'child_process';
import fs from 'fs';
import MenuBuilder from './menu';
import { resolveHtmlPath } from './util';
import { readSqlFilesFromZip, buildZipIndex, streamWordlistFromZip, findWordlistsInZip, cleanupTempWordlist, streamGzipToTemp } from './zipStreamReader';

class AppUpdater {
  constructor() {
    log.transports.file.level = 'info';
    autoUpdater.logger = log;
    autoUpdater.checkForUpdatesAndNotify();
  }
}

let mainWindow: BrowserWindow | null = null;

ipcMain.on('ipc-example', async (event, arg) => {
  const msgTemplate = (pingPong: string) => `IPC test: ${pingPong}`;
  console.log(msgTemplate(arg));
  event.reply('ipc-example', msgTemplate('pong'));
});

// Global variable to store current cracking process
let currentCrackingProcess: any = null;

// Save temporary ZIP file from renderer
ipcMain.handle('save-temp-zip', async (event, { fileName, data }: { fileName: string; data: number[] }) => {
  return new Promise((resolve) => {
    try {
      const tempDir = path.join(app.getPath('temp'), 'zip-upload');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const tempFilePath = path.join(tempDir, fileName);
      const buffer = Buffer.from(data);
      
      fs.writeFileSync(tempFilePath, buffer);
      
      console.log('[Temp] Saved temporary ZIP:', tempFilePath);
      resolve(tempFilePath);
    } catch (err) {
      console.error('[Temp] Error saving ZIP:', err);
      resolve(null);
    }
  });
});

// Find wordlists in ZIP file handler
ipcMain.handle('find-wordlists-in-zip', async (event, zipPath: string) => {
  return new Promise(async (resolve) => {
    try {
      console.log('[Wordlist] Finding wordlists in ZIP:', zipPath);
      
      if (!fs.existsSync(zipPath)) {
        resolve({ 
          success: false, 
          error: 'ZIP file not found' 
        });
        return;
      }

      const wordlists = await findWordlistsInZip(zipPath);
      
      console.log(`[Wordlist] Found ${wordlists.length} wordlist file(s)`);
      
      resolve({ 
        success: true, 
        wordlists: wordlists
      });
    } catch (err) {
      console.error('[Wordlist] Error finding wordlists:', err);
      resolve({ 
        success: false, 
        error: `Failed to find wordlists: ${String(err)}` 
      });
    }
  });
});

// Stream wordlist from ZIP handler
ipcMain.handle('stream-wordlist-from-zip', async (event, zipPath: string, wordlistPath: string) => {
  return new Promise(async (resolve) => {
    try {
      console.log('[Wordlist] Streaming from ZIP:', wordlistPath);
      
      if (!fs.existsSync(zipPath)) {
        resolve({ 
          success: false, 
          error: 'ZIP file not found' 
        });
        return;
      }

      const tempFilePath = await streamWordlistFromZip(zipPath, wordlistPath);
      
      console.log('[Wordlist] Successfully streamed to:', tempFilePath);
      
      resolve({ 
        success: true, 
        tempFilePath: tempFilePath
      });
    } catch (err) {
      console.error('[Wordlist] Stream error:', err);
      resolve({ 
        success: false, 
        error: `Failed to stream wordlist: ${String(err)}` 
      });
    }
  });
});

// Cleanup temporary wordlist handler
ipcMain.handle('cleanup-temp-wordlist', async (event, tempFilePath: string) => {
  return new Promise((resolve) => {
    const success = cleanupTempWordlist(tempFilePath);
    resolve({ success });
  });
});

// Find available wordlists in hashcat directory and \data folder
ipcMain.handle('find-local-wordlists', async (event) => {
  return new Promise((resolve) => {
    try {
      const isDev = process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';
      
      let hashcatDir: string;
      let baseDir: string;
      
      if (isDev) {
        hashcatDir = path.join(process.cwd(), 'plugin', 'hashcat-7.1.2');
        baseDir = process.cwd();
      } else {
        baseDir = path.dirname(app.getPath('exe'));
        hashcatDir = path.join(baseDir, 'plugin', 'hashcat-7.1.2');
      }

      const dataDir = path.join(baseDir, 'data');
      const wordlists: Array<{ name: string; path: string; size: number; location: string }> = [];
      const wordlistExtensions = ['.txt', '.dict', '.lst', '.wordlist', '.words', '.zip', '.gz'];

      // Search for wordlist files in data directory (priority)
      const searchDir = (dir: string, locationLabel: string) => {
        if (!fs.existsSync(dir)) return;
        
        const files = fs.readdirSync(dir);
        files.forEach(file => {
          const filePath = path.join(dir, file);
          const stat = fs.statSync(filePath);
          
          if (stat.isFile()) {
            const fileLower = file.toLowerCase();
            if (wordlistExtensions.some(ext => fileLower.endsWith(ext))) {
              wordlists.push({
                name: file,
                path: filePath,
                size: stat.size,
                location: locationLabel
              });
            }
          }
        });
      };

      // Search data folder first (priority)
      searchDir(dataDir, 'data');
      
      // Then search hashcat folder
      searchDir(hashcatDir, 'hashcat');

      const exePath = app.getPath('exe');
      const electronPath = process.execPath;

      console.log('[Wordlist] Data dir:', dataDir);
      console.log('[Wordlist] Hashcat dir:', hashcatDir);
      console.log('[Wordlist] App exe path:', exePath);
      console.log('[Wordlist] Electron path:', electronPath);
      console.log(`[Wordlist] Found ${wordlists.length} wordlist file(s)`);

      resolve({
        success: true,
        wordlists,
        paths: {
          dataDir,
          hashcatDir,
          appExePath: exePath,
          electronPath,
          cwd: process.cwd()
        }
      });
    } catch (err) {
      console.error('[Wordlist] Error finding local wordlists:', err);
      resolve({
        success: false,
        error: String(err),
        wordlists: [],
        paths: {}
      });
    }
  });
});

// Hashcat password cracking handler with real-time logs
ipcMain.handle('crack-password', async (event, hash: string, wordlistPath?: string) => {
  return new Promise(async (resolve) => {
    try {
      // Get the correct path whether in development or production
      const isDev = process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';
      
      let hashcatDir: string;
      let hashcatPath: string;
      
      if (isDev) {
        // Development: Use the plugin folder in the project root
        hashcatDir = path.join(process.cwd(), 'plugin', 'hashcat-7.1.2');
        hashcatPath = path.join(hashcatDir, 'hashcat.exe');
      } else {
        // Production: Use the plugin folder next to the .exe
        hashcatDir = path.join(path.dirname(app.getPath('exe')), 'plugin', 'hashcat-7.1.2');
        hashcatPath = path.join(hashcatDir, 'hashcat.exe');
      }

      console.log('[Hashcat] Directory:', hashcatDir);
      console.log('[Hashcat] Executable path:', hashcatPath);
      console.log('[Hashcat] Path exists:', fs.existsSync(hashcatPath));

      if (!fs.existsSync(hashcatPath)) {
        resolve({ 
          success: false, 
          error: 'Hashcat not found. Please ensure plugin folder is in the correct location.' 
        });
        return;
      }

      // Create temporary files for hash and output
      const tempDir = path.join(app.getPath('temp'), 'hashcat-temp');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const hashFile = path.join(tempDir, `hash-${Date.now()}.txt`);
      const outputFile = path.join(tempDir, `output-${Date.now()}.txt`);

      // Write hash to file
      fs.writeFileSync(hashFile, hash);

      // Determine base directory (next to .exe in production)
      const baseDir = isDev ? process.cwd() : path.dirname(app.getPath('exe'));
      const dataDir = path.join(baseDir, 'data');

      // Check for wordlists in order of preference
      let dictPath: string = '';
      let needsZipExtraction = false;
      let needsGzipExtraction = false;
      let zipWordlistPath: string | null = null;
      let gzipWordlistPath: string | null = null;
      
      // Use custom wordlist path if provided (e.g., from ZIP streaming in UI)
      if (wordlistPath && fs.existsSync(wordlistPath)) {
        dictPath = wordlistPath;
        console.log('[Hashcat] Using custom wordlist:', dictPath);
      } else {
        // PRIORITY 1: Check \data\wordlist.txt
        const dataTxtPath = path.join(dataDir, 'wordlist.txt');
        if (fs.existsSync(dataTxtPath)) {
          dictPath = dataTxtPath;
          console.log('[Hashcat] Using \data\wordlist.txt');
        }
        
        // PRIORITY 2: Check \data\wordlist.gz
        if (!dictPath) {
          const dataGzPath = path.join(dataDir, 'wordlist.gz');
          if (fs.existsSync(dataGzPath)) {
            needsGzipExtraction = true;
            gzipWordlistPath = dataGzPath;
            dictPath = dataGzPath; // Will be replaced after extraction
            console.log('[Hashcat] Found \data\wordlist.gz, will extract');
          }
        }
        
        // PRIORITY 3: Check \data\wordlist.zip
        if (!dictPath) {
          const dataZipPath = path.join(dataDir, 'wordlist.zip');
          if (fs.existsSync(dataZipPath)) {
            needsZipExtraction = true;
            zipWordlistPath = dataZipPath;
            dictPath = dataZipPath; // Will be replaced after extraction
            console.log('[Hashcat] Found \data\wordlist.zip, will extract first wordlist');
          }
        }
        
        // PRIORITY 4: Fallback to hashcat folder wordlists
        if (!dictPath) {
          const possibleDicts = [
            path.join(hashcatDir, 'realhuman_phill.txt'),
            path.join(hashcatDir, 'rockyou.txt'),
            path.join(hashcatDir, 'wordlist.txt'),
            path.join(hashcatDir, 'example.dict'),
          ];
          dictPath = possibleDicts.find(dict => fs.existsSync(dict)) || path.join(hashcatDir, 'wordlist.txt');
          console.log('[Hashcat] Using fallback wordlist from hashcat folder');
        }
      }

      console.log('[Hashcat] Dictionary path:', dictPath);
      console.log('[Hashcat] Dict exists:', fs.existsSync(dictPath));

      // If we need to extract from \data\wordlist.gz, do it now
      if (needsGzipExtraction && gzipWordlistPath) {
        console.log('[Hashcat] Extracting wordlist from:', gzipWordlistPath);
        
        try {
          const extractedPath = await streamGzipToTemp(gzipWordlistPath);
          dictPath = extractedPath;
          console.log('[Hashcat] Gzip extracted to:', dictPath);
        } catch (gzipErr) {
          console.error('[Hashcat] Gzip extraction failed:', gzipErr);
          // Continue with fallback dictPath
        }
      }

      // If we need to extract from \data\wordlist.zip, do it now
      if (needsZipExtraction && zipWordlistPath) {
        console.log('[Hashcat] Extracting wordlist from:', zipWordlistPath);
        
        try {
          // Find first wordlist in the ZIP
          const wordlistsInZip = await findWordlistsInZip(zipWordlistPath);
          
          if (wordlistsInZip.length > 0) {
            // Stream the first wordlist to temp
            const firstWordlist = wordlistsInZip[0];
            console.log('[Hashcat] Streaming wordlist:', firstWordlist.name);
            
            const extractedPath = await streamWordlistFromZip(zipWordlistPath, firstWordlist.tempPath);
            dictPath = extractedPath;
            console.log('[Hashcat] Wordlist extracted to:', dictPath);
          } else {
            console.log('[Hashcat] No wordlists found in ZIP, using fallback');
          }
        } catch (zipErr) {
          console.error('[Hashcat] ZIP extraction failed:', zipErr);
          // Continue with fallback dictPath
        }
      }

      if (!fs.existsSync(dictPath)) {
        resolve({ 
          success: false, 
          error: 'No dictionary file found. Wordlist not available.' 
        });
        return;
      }

      // Determine hash type based on length and format
      let hashMode = '6100'; // Default: Whirlpool (SAMP)
      let hashModeName = 'Whirlpool';
      
      // Detect bcrypt first
      if (/^\$2[aby]\$/.test(hash)) {
        hashMode = '3200'; // bcrypt
        hashModeName = 'bcrypt';
      }
      // Detect hash type by length and content
      else if (hash.length === 128) {
        hashMode = '6100'; // Whirlpool (SAMP default)
        hashModeName = 'Whirlpool';
      } else if (hash.length === 64) {
        hashMode = '1400'; // SHA-256
        hashModeName = 'SHA-256';
      } else if (hash.length === 40) {
        hashMode = '100'; // SHA-1
        hashModeName = 'SHA-1';
      } else if (hash.length === 32) {
        hashMode = '0'; // MD5
        hashModeName = 'MD5';
      }

      console.log('[Hashcat] Hash length:', hash.length, 'Mode:', hashMode, `(${hashModeName})`);
      console.log('[Hashcat] Dictionary:', path.basename(dictPath));

      const startTime = Date.now();
      
      // Send hash mode info to renderer
      if (mainWindow && mainWindow.webContents) {
        mainWindow.webContents.send('crack-log', `Hash Mode: ${hashMode} (${hashModeName})`);
        mainWindow.webContents.send('crack-log', `Dictionary: ${path.basename(dictPath)}`);
      }
      
      // Use spawn for real-time streaming output
      const hashcatProcess = spawn(hashcatPath, [
        '-m', hashMode,
        '-a', '0',
        '--force',
        '--potfile-disable',
        '-O',
        hashFile,
        dictPath,
        '--outfile', outputFile,
        '--status',
        '--status-timer=1'
      ], { 
        cwd: hashcatDir
      });

      // Store current process for cancellation
      currentCrackingProcess = hashcatProcess;

      // Stream stdout in real-time
      hashcatProcess.stdout.on('data', (data) => {
        const message = data.toString().trim();
        if (message) {
          console.log('[Hashcat]', message);
          if (mainWindow && mainWindow.webContents) {
            mainWindow.webContents.send('crack-log', message);
          }
        }
      });

      // Stream stderr in real-time
      hashcatProcess.stderr.on('data', (data) => {
        const message = data.toString().trim();
        if (message) {
          console.log('[Hashcat Error]', message);
          if (mainWindow && mainWindow.webContents) {
            mainWindow.webContents.send('crack-log', `[Error] ${message}`);
          }
        }
      });

      // Handle process completion
      hashcatProcess.on('close', (code) => {
        const duration = ((Date.now() - startTime) / 1000).toFixed(2);
        
        try {
          console.log('[Hashcat] Process completed with code:', code);
          console.log('[Hashcat] Duration:', duration, 'seconds');
          
          // Check if output file exists and read it
          if (fs.existsSync(outputFile)) {
            const result = fs.readFileSync(outputFile, 'utf8').trim();
            
            if (result) {
              // Format: hash:password
              const parts = result.split(':');
              const password = parts.length > 1 ? parts.slice(1).join(':') : result;
              
              // Cleanup
              if (fs.existsSync(hashFile)) fs.unlinkSync(hashFile);
              if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile);
              
              console.log('[Hashcat] Success! Password:', password);
              if (mainWindow && mainWindow.webContents) {
                mainWindow.webContents.send('crack-log', `PASSWORD FOUND: ${password}`);
                mainWindow.webContents.send('crack-log', `Time: ${duration}s`);
              }
              resolve({ success: true, password, duration, wordlistPath });
              return;
            }
          }

          // Cleanup
          if (fs.existsSync(hashFile)) fs.unlinkSync(hashFile);
          if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile);

          console.log('[Hashcat] Failed - No match in dictionary');
          if (mainWindow && mainWindow.webContents) {
            mainWindow.webContents.send('crack-log', 'Password not found in dictionary');
            mainWindow.webContents.send('crack-log', `Time: ${duration}s`);
          }
          resolve({ 
            success: false, 
            error: 'Password not found in dictionary. Try a better wordlist.',
            duration,
            wordlistPath
          });
        } catch (err) {
          console.error('[Hashcat] Error processing result:', err);
          if (mainWindow && mainWindow.webContents) {
            mainWindow.webContents.send('crack-log', `Error: ${String(err)}`);
          }
          resolve({ success: false, error: 'Error processing result' });
        }
      });

      // Handle process errors
      hashcatProcess.on('error', (err) => {
        console.error('[Hashcat] Process error:', err);
        if (mainWindow && mainWindow.webContents) {
          mainWindow.webContents.send('crack-log', `Process error: ${err.message}`);
        }
        resolve({ success: false, error: `Process error: ${err.message}` });
      });
    } catch (err) {
      console.error('[Hashcat] Error:', err);
      resolve({ success: false, error: String(err) });
    }
  });
});

// Cancel cracking process handler
ipcMain.handle('cancel-crack', async () => {
  if (currentCrackingProcess) {
    console.log('[Hashcat] Canceling process...');
    currentCrackingProcess.kill();
    currentCrackingProcess = null;
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('crack-log', 'Crack process canceled by user');
    }
    return { success: true };
  }
  return { success: false, error: 'No process to cancel' };
});

// Extract archive handler (ZIP support with streaming - no disk extraction)
ipcMain.handle('extract-archive', async (event, filePath: string) => {
  return new Promise(async (resolve) => {
    try {
      console.log('[Archive] Streaming from ZIP:', filePath);
      
      // Validate file exists
      if (!fs.existsSync(filePath)) {
        resolve({ 
          success: false, 
          error: 'ZIP file not found' 
        });
        return;
      }

      // Detect file type
      const ext = path.extname(filePath).toLowerCase();
      
      if (ext === '.zip') {
        try {
          // Use streaming reader - no disk extraction needed
          const sqlFiles = await readSqlFilesFromZip(filePath);
          
          if (sqlFiles.length === 0) {
            resolve({ 
              success: false, 
              error: 'No SQL files found in the ZIP archive.' 
            });
            return;
          }

          console.log(`[Archive] Streamed ${sqlFiles.length} SQL file(s) from ZIP`);
          
          resolve({ 
            success: true, 
            files: sqlFiles.map(f => ({
              name: f.name,
              content: f.content
            })),
            tempDir: null // No temp dir needed with streaming
          });
        } catch (err) {
          console.error('[Archive] ZIP streaming error:', err);
          resolve({ 
            success: false, 
            error: `Failed to read ZIP: ${String(err)}` 
          });
        }
      } else if (ext === '.rar') {
        resolve({ 
          success: false, 
          error: 'RAR extraction not yet supported. Please use ZIP files or extract manually.' 
        });
      } else {
        resolve({ 
          success: false, 
          error: 'Unsupported file format. Please use ZIP files.' 
        });
      }
    } catch (err) {
      console.error('[Archive] Error:', err);
      resolve({ 
        success: false, 
        error: `Extraction failed: ${String(err)}` 
      });
    }
  });
});

// Build ZIP index handler (like rockyou2024's BuildZipIndex)
ipcMain.handle('build-zip-index', async (event, filePath: string) => {
  return new Promise(async (resolve) => {
    try {
      console.log('[Archive] Building index for:', filePath);
      
      const index = await buildZipIndex(filePath);
      const indexObj: Record<string, { size: number }> = {};
      
      index.forEach((value, key) => {
        indexObj[key] = value;
      });

      console.log(`[Archive] Index built with ${index.size} file(s)`);
      
      resolve({ 
        success: true, 
        index: indexObj
      });
    } catch (err) {
      console.error('[Archive] Index build error:', err);
      resolve({ 
        success: false, 
        error: `Failed to build index: ${String(err)}` 
      });
    }
  });
});

// Cleanup extracted files handler (no-op now since we use streaming)
ipcMain.handle('cleanup-temp-dir', async (event, tempDir: string) => {
  // With streaming reader, no temporary directory is created
  // This handler is kept for backward compatibility
  return { success: true };
});

if (process.env.NODE_ENV === 'production') {
  const sourceMapSupport = require('source-map-support');
  sourceMapSupport.install();
}

const isDebug =
  process.env.NODE_ENV === 'development' || process.env.DEBUG_PROD === 'true';

if (isDebug) {
  // require('electron-debug').default();
}

const installExtensions = async () => {
  const installer = require('electron-devtools-installer');
  const forceDownload = !!process.env.UPGRADE_EXTENSIONS;
  const extensions = ['REACT_DEVELOPER_TOOLS'];

  return installer
    .default(
      extensions.map((name) => installer[name]),
      forceDownload,
    )
    .catch(console.log);
};

const createWindow = async () => {
  if (isDebug) {
    await installExtensions();
  }

  const RESOURCES_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'assets')
    : path.join(__dirname, '../../assets');

  const getAssetPath = (...paths: string[]): string => {
    return path.join(RESOURCES_PATH, ...paths);
  };

  mainWindow = new BrowserWindow({
    show: false,
    width: 1024,
    height: 720,
    minWidth: 1024,
    minHeight: 720,
    title: 'Password Cracker',
    icon: getAssetPath('icon.png'),
    webPreferences: {
      preload: app.isPackaged
        ? path.join(__dirname, 'preload.js')
        : path.join(__dirname, '../../.erb/dll/preload.js'),
    },
  });

  mainWindow.removeMenu();

  mainWindow.loadURL(resolveHtmlPath('index.html'));

  mainWindow.on('ready-to-show', () => {
    if (!mainWindow) {
      throw new Error('"mainWindow" is not defined');
    }
    if (process.env.START_MINIMIZED) {
      mainWindow.minimize();
    } else {
      mainWindow.show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // const menuBuilder = new MenuBuilder(mainWindow);
  // menuBuilder.buildMenu();

  // Open urls in the user's browser
  mainWindow.webContents.setWindowOpenHandler((edata) => {
    shell.openExternal(edata.url);
    return { action: 'deny' };
  });

  // Remove this if your app does not use auto updates
  // eslint-disable-next-line
  new AppUpdater();
};

/**
 * Add event listeners...
 */

app.on('window-all-closed', () => {
  // Respect the OSX convention of having the application in memory even
  // after all windows have been closed
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app
  .whenReady()
  .then(() => {
    createWindow();
    app.on('activate', () => {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (mainWindow === null) createWindow();
    });
  })
  .catch(console.log);
