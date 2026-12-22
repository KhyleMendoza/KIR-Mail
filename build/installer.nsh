; fix the start menu shortcut and let the app come to the front
!macro customInstall
  CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
  WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ; name and icon Windows shows on notifications
  WriteRegStr HKCU "Software\Classes\AppUserModelId\${APP_ID}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "Software\Classes\AppUserModelId\${APP_ID}" "IconUri" "$INSTDIR\resources\icon.png"
  System::Call 'user32::AllowSetForegroundWindow(i -1)'
!macroend

; close the running app nicely before updating
!macro customInit
  ${if} ${FileExists} "$LOCALAPPDATA\Programs\kir-mail\KIR Mail.exe"
    nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
    Pop $R0
    ${if} $R0 == 0
      ExecWait '"$LOCALAPPDATA\Programs\kir-mail\KIR Mail.exe" --quit'
    ${endIf}
  ${endIf}
!macroend

; remove the startup entry on uninstall
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\com.lkphils.kirmail"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.lkphils.kirmail"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.lkphils.kirmail"
  ${endIf}
!macroend
