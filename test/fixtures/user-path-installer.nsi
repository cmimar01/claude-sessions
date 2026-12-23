# Only the parts of build/installer.nsh that change the PATH, with a script in SCRIPT_DIR that stands in for
# build/user-path.ps1. It installs nothing. UNINSTALL is defined for the part of the uninstaller.
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include LogicLib.nsh
!include FileFunc.nsh
!define BUILD_RESOURCES_DIR "${SCRIPT_DIR}"

# As electron-builder defines it.
!macro _isUpdated _a _b _t _f
  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} $R9 "--updated" $R8
  IfErrors `${_f}` `${_t}`
!macroend
!define isUpdated `"" isUpdated ""`

!ifdef UNINSTALL
  !define BUILD_UNINSTALLER
!endif
!include "${INSTALLER_SCRIPT}"
Name "claude-sessions-test"
OutFile "${OUT_FILE}"

Function .onInit
  StrCpy $INSTDIR "${APP_DIR}"
  !ifndef UNINSTALL
    !insertmacro customInit
  !endif
FunctionEnd

Section
  !ifdef UNINSTALL
    !insertmacro customUnInstall
  !else
    # As if the old version had been removed.
    RMDir /r "$INSTDIR\bin"
    !insertmacro customInstall
  !endif
SectionEnd
