; Windows installer for the HornbillOS desktop app. Built by
; .github/workflows/desktop-app.yml:  iscc /DAppVersion=1.2.3 hornbillos.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{0E15BBF5-4E55-4A84-A44D-6526F3B0EDE3}
AppName=HornbillOS
AppVersion={#AppVersion}
AppPublisher=HornbillOS
DefaultDirName={autopf}\HornbillOS
DefaultGroupName=HornbillOS
DisableProgramGroupPage=yes
; Installs for the current user without asking for admin rights.
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\..\dist
OutputBaseFilename=HornbillOS-{#AppVersion}-windows-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\HornbillOS.exe

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\..\..\ui\build\windows\x64\runner\Release\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\HornbillOS"; Filename: "{app}\HornbillOS.exe"
Name: "{autodesktop}\HornbillOS"; Filename: "{app}\HornbillOS.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\HornbillOS.exe"; Description: "{cm:LaunchProgram,HornbillOS}"; Flags: nowait postinstall skipifsilent
