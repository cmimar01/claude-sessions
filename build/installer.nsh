# Two things: how the app ends before its files are replaced, and the folder of the command `claude-sessions` in the PATH
# of the user.

# electron-builder would end every process in the folder of the app, and with it the backend and all sessions. Instead
# the backend ends itself, and the user decides about sessions that run. Used by the installer and the uninstaller.
# Whatever still runs afterwards the user has to close.

# Leaves 1 in $R2 if a program runs: Windows then refuses to open it for writing with error 32. Other errors, such as
# missing rights, do not go away by waiting and are left to the installer.
!macro checkInUse FILE
  System::Call 'kernel32::CreateFile(t "${FILE}", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p .R3 ?e'
  Pop $R0
  ${If} $R3 != -1
    System::Call 'kernel32::CloseHandle(p R3)'
  ${ElseIf} $R0 == 32
    StrCpy $R2 1
  ${EndIf}
!macroend

!macro quitWithError
  SetErrorLevel 2
  Quit
!macroend

!macro customCheckAppRunning
  # Silent is an update, for which the user has agreed already, or someone who cannot be asked.
  StrCpy $R1 ""
  ${If} ${Silent}
    StrCpy $R1 "--end-sessions"
  ${EndIf}

  # How often to try again without a question. Nobody would see one of a silent installer.
  StrCpy $R4 0
  ${If} ${Silent}
    StrCpy $R4 5
  ${EndIf}

  # Each attempt asks the backend anew. $R2 is 1 as long as another one is needed.
  ${Do}
    StrCpy $R2 0
    StrCpy $R0 0
    ${If} ${FileExists} "$INSTDIR\resources\node\node.exe"
    ${AndIf} ${FileExists} "$INSTDIR\resources\app\backend\end.js"
      nsExec::ExecToStack /TIMEOUT=60000 '"$INSTDIR\resources\node\node.exe" "$INSTDIR\resources\app\backend\end.js" $R1'
      Pop $R0
      Pop $R3
    ${EndIf}

    ${If} $R0 == 3
      ${IfNot} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$R3$\r$\n$\r$\nJetzt beenden? Laufende Antworten brechen ab. Danach lassen sich alle Sessions fortsetzen." /SD IDCANCEL IDOK`
        !insertmacro quitWithError
      ${EndIf}
      StrCpy $R1 "--end-sessions"
      StrCpy $R2 1
    ${ElseIf} $R0 == 2
      ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Claude Code und Plugins werden gerade aktualisiert. Bitte warte, bis das fertig ist. Endet es nicht, hilft ein Neustart des Computers." /SD IDCANCEL IDRETRY`
        !insertmacro quitWithError
      ${EndIf}
      StrCpy $R2 1
    ${Else}
      # A window needs a moment to close.
      StrCpy $R5 20
      ${Do}
        StrCpy $R2 0
        !insertmacro checkInUse "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        !insertmacro checkInUse "$INSTDIR\resources\node\node.exe"
        ${If} $R2 == 0
        ${OrIf} $R5 == 0
          ${ExitDo}
        ${EndIf}
        IntOp $R5 $R5 - 1
        Sleep 250
      ${Loop}
      ${If} $R2 == 1
        ${If} $R4 > 0
          IntOp $R4 $R4 - 1
        ${ElseIfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Claude Sessions läuft noch. Bitte schliesse das Fenster und versuche es dann nochmals.$\r$\n$\r$\nIst kein Fenster offen, reagiert der Hintergrundprozess von Claude Sessions nicht. Dann hilft ein Neustart des Computers." /SD IDCANCEL IDRETRY`
          !insertmacro quitWithError
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${LoopWhile} $R2 == 1
!macroend

# ACTION is add or remove. If it fails, for example since a policy forbids PowerShell, only the command is missing.
!macro changeUserPath ACTION
  InitPluginsDir
  File "/oname=$PLUGINSDIR\user-path.ps1" "${BUILD_RESOURCES_DIR}\user-path.ps1"
  nsExec::ExecToStack /TIMEOUT=60000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\user-path.ps1" ${ACTION} "$INSTDIR\bin"'
  Pop $R0
  Pop $R3
  ${If} $R0 == 0
    # Tells the open programs, so that a new terminal knows the command: WM_SETTINGCHANGE to all windows, skipping those
    # that hang.
    System::Call 'user32::SendMessageTimeoutW(p 0xFFFF, i 0x1A, p 0, w "Environment", i 2, i 1000, p 0)'
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
  Var hadCommand

  !macro customInit
    StrCpy $hadCommand 0
    ${If} ${FileExists} "$INSTDIR\bin\claude-sessions.cmd"
      StrCpy $hadCommand 1
    ${EndIf}
  !macroend

  # An update of the app leaves the PATH alone, so whoever has removed the entry does not get it again. Only the update
  # from a version without the command adds it, as an installation by hand does.
  !macro customInstall
    ${IfNot} ${isUpdated}
    ${OrIf} $hadCommand == 0
      !insertmacro changeUserPath add
    ${EndIf}
  !macroend
!endif

# The installer runs the old uninstaller too, always with --updated.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro changeUserPath remove
  ${EndIf}
!macroend
