@echo off
echo ========================================
echo Password Cracker - Portable Build Script
echo ========================================
echo.

echo [1/6] Building application...
call npm run build
if %errorlevel% neq 0 (
    echo Build failed!
    pause
    exit /b 1
)

echo.
echo [2/6] Packaging with electron-builder...
call electron-builder build --win --dir
if %errorlevel% neq 0 (
    echo Packaging failed!
    pause
    exit /b 1
)

echo.
echo [3/6] Updating app.asar with latest code...
call npx asar extract "release\build\win-unpacked\resources\app.asar" "release\temp-extracted"
if %errorlevel% neq 0 (
    echo Failed to extract asar!
    pause
    exit /b 1
)

echo.
echo [4/6] Copying updated files to asar...
xcopy /E /I /Y "release\app\dist" "release\temp-extracted\dist"

echo.
echo [5/6] Repacking app.asar...
call npx asar pack "release\temp-extracted" "release\build\win-unpacked\resources\app.asar"
if %errorlevel% neq 0 (
    echo Failed to pack asar!
    pause
    exit /b 1
)

echo Cleaning up temporary files...
rmdir /S /Q "release\temp-extracted"

echo.
echo [6/6] Copying plugin and data folders...
xcopy /E /I /Y plugin "release\build\win-unpacked\plugin"
xcopy /E /I /Y data "release\build\win-unpacked\data"

echo.
echo ========================================
echo BUILD COMPLETE!
echo ========================================
echo.
echo Portable application is ready at:
echo release\build\win-unpacked\
echo.
echo You can run: "Password Cracker.exe"
echo.
echo To add custom wordlists:
echo - Place wordlist.txt, wordlist.gz, or wordlist.zip in the \data folder
echo - See data\README.txt for instructions
echo.
pause
