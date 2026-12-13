Unicode true
!include "MUI2.nsh"

Name "MASTERBRAIN 2.0.0"
OutFile "../dist/installers/MASTERBRAIN-Setup-2.0.0-win-x64.exe"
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
  SetOutPath "$INSTDIR"
  File /r "../dist/installers/win-unpacked\*.*"

  WriteRegStr HKCU "Software\MASTERBRAIN" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "DisplayName" "MASTERBRAIN IDE"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "DisplayVersion" "2.0.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "Publisher" "MASTERBRAIN Open Source (MIT)"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "DisplayIcon" "$INSTDIR\MASTERBRAIN.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN" "UninstallString" '"$INSTDIR\Uninstall MASTERBRAIN.exe"'

  CreateDirectory "$SMPROGRAMS\MASTERBRAIN"
  CreateShortcut "$SMPROGRAMS\MASTERBRAIN\MASTERBRAIN.lnk" "$INSTDIR\MASTERBRAIN.exe" "" "$INSTDIR\MASTERBRAIN.exe" 0
  CreateShortcut "$SMPROGRAMS\MASTERBRAIN\Uninstall MASTERBRAIN.lnk" "$INSTDIR\Uninstall MASTERBRAIN.exe"
  CreateShortcut "$DESKTOP\MASTERBRAIN.lnk" "$INSTDIR\MASTERBRAIN.exe" "" "$INSTDIR\MASTERBRAIN.exe" 0

  WriteUninstaller "$INSTDIR\Uninstall MASTERBRAIN.exe"
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\MASTERBRAIN.lnk"
  RMDir /r "$SMPROGRAMS\MASTERBRAIN"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\MASTERBRAIN"
  DeleteRegKey HKCU "Software\MASTERBRAIN"
SectionEnd
