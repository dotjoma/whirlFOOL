/**
 * Streaming ZIP Reader - Similar to rockyou2024 implementation
 * Reads SQL/wordlist files directly from ZIP archives without extracting to disk
 */

import { createWriteStream, WriteStream } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import * as yauzl from 'yauzl';
import { createGunzip } from 'zlib';
import { createReadStream } from 'fs';
import { pipeline } from 'stream/promises';

export interface SqlFileFromZip {
  name: string;
  content: string;
}

export interface WordlistFromZip {
  name: string;
  tempPath: string;
  size: number;
}

/**
 * Read SQL files from a ZIP archive using streaming (no disk extraction)
 * Properly handles MULTIPLE SQL files
 */
export async function readSqlFilesFromZip(zipPath: string): Promise<SqlFileFromZip[]> {
  return new Promise((resolve, reject) => {
    const sqlFiles: SqlFileFromZip[] = [];
    let pendingReads = 0;
    let entriesEnded = false;

    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        reject(new Error(`Failed to open ZIP: ${err.message}`));
        return;
      }

      if (!zipfile) {
        resolve(sqlFiles);
        return;
      }

      const checkComplete = () => {
        if (entriesEnded && pendingReads === 0) {
          zipfile.close();
          resolve(sqlFiles);
        }
      };

      zipfile.on('entry', (entry) => {
        const fileName = entry.fileName;
        const fileNameLower = fileName.toLowerCase();
        
        // Check if it's a SQL file
        const isSqlFile = (fileNameLower.endsWith('.sql') || 
                           fileNameLower.endsWith('.sqlit') || 
                           fileNameLower.endsWith('.sqlite') || 
                           fileNameLower.endsWith('.sqlite3') ||
                           fileNameLower.endsWith('.db')) && 
                          !fileName.endsWith('/');
        
        if (isSqlFile) {
          pendingReads++;
          console.log(`[ZIP] Found SQL file: ${fileName}`);
          
          let fileContent = '';

          zipfile.openReadStream(entry, (err, readStream) => {
            if (err) {
              console.error(`Error reading ${fileName}:`, err);
              pendingReads--;
              checkComplete();
              return;
            }

            if (!readStream) {
              console.warn(`No read stream for ${fileName}`);
              pendingReads--;
              checkComplete();
              return;
            }

            readStream.on('data', (chunk: Buffer) => {
              fileContent += chunk.toString('utf8');
            });

            readStream.on('end', () => {
              sqlFiles.push({
                name: fileName,
                content: fileContent
              });
              console.log(`[ZIP] Loaded SQL file: ${fileName} (${fileContent.length} bytes)`);
              pendingReads--;
              checkComplete();
            });

            readStream.on('error', (streamErr: any) => {
              console.error(`Error reading stream for ${fileName}:`, streamErr);
              pendingReads--;
              checkComplete();
            });
          });
        }
        
        // IMPORTANT: Always call readEntry to continue iterating
        zipfile.readEntry();
      });

      zipfile.on('end', () => {
        entriesEnded = true;
        console.log(`[ZIP] Entry iteration complete. Found ${sqlFiles.length} SQL file(s) so far, ${pendingReads} still reading`);
        checkComplete();
      });

      zipfile.on('error', (err: any) => {
        reject(new Error(`ZIP error: ${err.message}`));
      });

      // Start reading entries
      zipfile.readEntry();
    });
  });
}

/**
 * Stream a wordlist file from ZIP to a temporary file
 * Returns the temporary file path for hashcat to use
 */
export async function streamWordlistFromZip(zipPath: string, wordlistPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const tempFileName = `wordlist-${Date.now()}-${Math.random().toString(36).substr(2, 9)}.txt`;
    const tempFilePath = join(tmpdir(), tempFileName);

    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        reject(new Error(`Failed to open ZIP: ${err.message}`));
        return;
      }

      if (!zipfile) {
        reject(new Error('Invalid ZIP file'));
        return;
      }

      let found = false;
      const writeStream: WriteStream = createWriteStream(tempFilePath);

      zipfile.on('entry', (entry: any) => {
        const fileName = entry.fileName;

        if (fileName === wordlistPath && !fileName.endsWith('/')) {
          found = true;
          console.log('[Wordlist] Streaming wordlist from ZIP:', fileName);

          zipfile.openReadStream(entry, (err: any, readStream: any) => {
            if (err) {
              zipfile.close();
              writeStream.destroy();
              reject(new Error(`Failed to read wordlist: ${err.message}`));
              return;
            }

            if (!readStream) {
              zipfile.close();
              writeStream.destroy();
              reject(new Error('No read stream'));
              return;
            }

            readStream.pipe(writeStream);

            writeStream.on('finish', () => {
              zipfile.close();
              console.log('[Wordlist] Wordlist streamed to:', tempFilePath);
              resolve(tempFilePath);
            });

            writeStream.on('error', (streamErr: any) => {
              zipfile.close();
              reject(new Error(`Stream error: ${streamErr.message}`));
            });
          });
        } else {
          zipfile.readEntry();
        }
      });

      zipfile.on('end', () => {
        if (!found) {
          zipfile.close();
          writeStream.destroy();
          reject(new Error(`Wordlist not found in ZIP: ${wordlistPath}`));
        }
      });

      zipfile.on('error', (err: any) => {
        writeStream.destroy();
        reject(new Error(`ZIP error: ${err.message}`));
      });

      zipfile.readEntry();
    });
  });
}

/**
 * Find all wordlist files in a ZIP archive
 */
export async function findWordlistsInZip(zipPath: string): Promise<WordlistFromZip[]> {
  return new Promise((resolve, reject) => {
    const wordlists: WordlistFromZip[] = [];
    const wordlistExtensions = ['.txt', '.dict', '.lst', '.wordlist', '.words'];

    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        reject(new Error(`Failed to open ZIP: ${err.message}`));
        return;
      }

      if (!zipfile) {
        resolve(wordlists);
        return;
      }

      zipfile.on('entry', (entry: any) => {
        const fileName = entry.fileName;
        const fileNameLower = fileName.toLowerCase();

        if (!fileName.endsWith('/') && wordlistExtensions.some(ext => fileNameLower.endsWith(ext))) {
          // Skip rockyou2024 (too large)
          if (!fileNameLower.includes('rockyou2024')) {
            wordlists.push({
              name: fileName,
              tempPath: fileName,
              size: entry.uncompressedSize || 0
            });
            console.log(`[Wordlist] Found: ${fileName} (${entry.uncompressedSize} bytes)`);
          }
        }

        // IMPORTANT: Always call readEntry to continue iterating
        zipfile.readEntry();
      });

      zipfile.on('end', () => {
        zipfile.close();
        console.log(`[Wordlist] Total wordlists found: ${wordlists.length}`);
        resolve(wordlists);
      });

      zipfile.on('error', (err: any) => {
        reject(new Error(`ZIP error: ${err.message}`));
      });

      zipfile.readEntry();
    });
  });
}

/**
 * Build an index of files in the ZIP
 */
export async function buildZipIndex(zipPath: string): Promise<Map<string, { size: number }>> {
  return new Promise((resolve, reject) => {
    const index = new Map<string, { size: number }>();

    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        reject(new Error(`Failed to open ZIP: ${err.message}`));
        return;
      }

      if (!zipfile) {
        resolve(index);
        return;
      }

      zipfile.on('entry', (entry: any) => {
        const fileName = entry.fileName;

        if (!fileName.endsWith('/')) {
          index.set(fileName, {
            size: entry.compressedSize || 0
          });
        }

        // IMPORTANT: Always call readEntry to continue iterating
        zipfile.readEntry();
      });

      zipfile.on('end', () => {
        zipfile.close();
        resolve(index);
      });

      zipfile.on('error', (err: any) => {
        reject(new Error(`ZIP error: ${err.message}`));
      });

      zipfile.readEntry();
    });
  });
}

/**
 * Stream a .gz file to a temporary uncompressed file
 * Returns the temporary file path for hashcat to use
 */
export async function streamGzipToTemp(gzipPath: string): Promise<string> {
  const tempFileName = `wordlist-${Date.now()}-${Math.random().toString(36).substring(2, 9)}.txt`;
  const tempFilePath = join(tmpdir(), tempFileName);

  try {
    const readStream = createReadStream(gzipPath);
    const gunzip = createGunzip();
    const writeStream = createWriteStream(tempFilePath);

    await pipeline(readStream, gunzip, writeStream);
    
    console.log('[Gzip] Extracted to:', tempFilePath);
    return tempFilePath;
  } catch (err) {
    throw new Error(`Failed to extract gzip: ${err}`);
  }
}

/**
 * Cleanup temporary wordlist files
 */
export function cleanupTempWordlist(tempFilePath: string): boolean {
  try {
    const fs = require('fs');
    if (fs.existsSync(tempFilePath)) {
      fs.unlinkSync(tempFilePath);
      console.log('[Wordlist] Cleaned up temp file:', tempFilePath);
      return true;
    }
  } catch (err) {
    console.error('[Wordlist] Cleanup error:', err);
  }
  return false;
}
