# Only the part of build/installer.nsh that ends the app, for a folder of the test. It installs nothing.
Unicode true
RequestExecutionLevel user
!include LogicLib.nsh
!define APP_EXECUTABLE_FILENAME "Claude Sessions.exe"
# Keeps the variable of the installer out, which nothing uses here.
!define BUILD_UNINSTALLER
!include "${INSTALLER_SCRIPT}"
Name "claude-sessions-test"
OutFile "${OUT_FILE}"

Section
  StrCpy $INSTDIR "${APP_DIR}"
  !insertmacro customCheckAppRunning
SectionEnd
