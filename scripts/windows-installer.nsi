Unicode true
!include "MUI2.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "2.1.0"
!endif

Name "MASTERBRAIN ${APP_VERSION}"
OutFile "../dist/installers/MASTERBRAIN-Setup-${APP_VERSION}-win-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\MASTERBRAIN"
InstallDirRegKey HKCU "Software\MASTERBRAIN" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID zlib

!define MUI_ICON "../desktop/assets/icon.ico"
!define MUI_UNICON "../desktop/assets/icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\MASTERBRAIN.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch MASTERBRAIN IDE"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "MASTERBRAIN" SecMain
  ; Gracefully ask any running MASTERBRAIN window to flush session state & exit before replacing EXEs
  nsExec::ExecToLog 'taskkill /IM MASTERBRAIN.exe'
  Sleep 800
  nsExec::ExecToLog 'taskkill /F /IM jetlite-core.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM MASTERBRAIN.exe /T'
  Sleep 1000

  ; Overwrite ONLY program binaries in $INSTDIR; NEVER touch %USERPROFILE%\.jetlite or %APPDATA%\MASTERBRAIN
  SetOverwrite on
  SetOutPath "$INSTDIR"
  File /r "../dist/installers/win-unpacked\*.*"

  WriteRegStr HKCU "Software\MASTERBRAIN" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "DisplayName" "MASTERBRAIN IDE"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "Publisher" "MASTERBRAIN Open Source (MIT)"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "DisplayIcon" "$INSTDIR\MASTERBRAIN.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "UninstallString" '"$INSTDIR\Uninstall MASTERBRAIN.exe"'

  CreateDirectory "$SMPROGRAMS\MASTERBRAIN"
  CreateShortcut "$SMPROGRAMS\MASTERBRAIN\MASTERBRAIN.lnk" "$INSTDIR\MASTERBRAIN.exe" "" "$INSTDIR\MASTERBRAIN.exe" 0
  CreateShortcut "$SMPROGRAMS\MASTERBRAIN\Uninstall MASTERBRAIN.lnk" "$INSTDIR\Uninstall MASTERBRAIN.exe"
  CreateShortcut "$DESKTOP\MASTERBRAIN.lnk" "$INSTDIR\MASTERBRAIN.exe" "" "$INSTDIR\MASTERBRAIN.exe" 0

  WriteUninstaller "$INSTDIR\Uninstall MASTERBRAIN.exe"
SectionEnd

Function .onInstSuccess
  ; When invoked silently by MASTERBRAIN in-app 1-click updater (/S), automatically relaunch into preserved session!
  IfSilent 0 +2
    Exec '"$INSTDIR\MASTERBRAIN.exe"'
FunctionEnd

Section "Uninstall"
  ; Note: User workspaces, ~/.jetlite settings, AI keys, DB connections, and plugins are intentionally preserved!
  Delete "$DESKTOP\MASTERBRAIN.lnk"
  RMDir /r "$SMPROGRAMS\MASTERBRAIN"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN"
  DeleteRegKey HKCU "Software\MASTERBRAIN"
SectionEnd
