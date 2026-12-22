# electron-builder would end every process in the folder of the app, and with it the backend and all sessions. Instead
# the backend ends itself, and the user decides about sessions that run. Used by the installer and the uninstaller.
# Whatever still runs afterwards the user has to close.

# Leaves 1 in $R2 if a program is in use, since Windows does not let it be written then.
!macro checkInUse FILE
  ${If} ${FileExists} "${FILE}"
    ClearErrors
    FileOpen $R3 "${FILE}" a
    ${If} ${Errors}
      StrCpy $R2 1
    ${Else}
      FileClose $R3
    ${EndIf}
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

  # $R2 is 1 as long as another attempt is needed.
  ${Do}
    StrCpy $R2 0
    ${If} ${FileExists} "$INSTDIR\resources\node\node.exe"
    ${AndIf} ${FileExists} "$INSTDIR\resources\app\backend\end.js"
      nsExec::ExecToStack /TIMEOUT=60000 '"$INSTDIR\resources\node\node.exe" "$INSTDIR\resources\app\backend\end.js" $R1'
      Pop $R0
      Pop $R3
      ${If} $R0 == 3
        ${IfNot} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$R3$\r$\n$\r$\nJetzt beenden? Laufende Antworten brechen ab. Danach lassen sich alle Sessions fortsetzen." /SD IDCANCEL IDOK`
          !insertmacro quitWithError
        ${EndIf}
        StrCpy $R1 "--end-sessions"
        StrCpy $R2 1
      ${ElseIf} $R0 == 2
        ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Claude Code und Plugins werden gerade aktualisiert. Bitte warte, bis das fertig ist." /SD IDCANCEL IDRETRY`
          !insertmacro quitWithError
        ${EndIf}
        StrCpy $R2 1
      ${EndIf}
    ${EndIf}
  ${LoopWhile} $R2 == 1

  # A window needs a moment to close, longer after an update, when nobody would see a question.
  StrCpy $R1 20
  ${If} ${Silent}
    StrCpy $R1 120
  ${EndIf}
  ${Do}
    StrCpy $R2 0
    !insertmacro checkInUse "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    !insertmacro checkInUse "$INSTDIR\resources\node\node.exe"
    ${If} $R2 == 1
      ${If} $R1 > 0
        IntOp $R1 $R1 - 1
        Sleep 250
      ${ElseIfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Claude Sessions läuft noch. Bitte schliesse das Fenster und versuche es dann nochmals." /SD IDCANCEL IDRETRY`
        !insertmacro quitWithError
      ${EndIf}
    ${EndIf}
  ${LoopWhile} $R2 == 1
!macroend
