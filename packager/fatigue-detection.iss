; 编译前先跑 node tools/build-sea.cjs 生成 _pack\launcher.exe
#define Name "驾驶员疲劳检测系统"
#define Ver "1.0.0"
#define Pub "Jaron-Zheng"
#define Url "https://jaron-zheng.github.io/fatigue-detection-system/"
#define Exe "launcher.exe"
#define Root ".."
#define PackDir "..\_pack"

[Setup]
AppId={{B7F3E2A1-4D5C-6E7F-8A9B-0C1D2E3F4A5B}
AppName={#Name}
AppVersion={#Ver}
AppVerName={#Name} v{#Ver}
AppPublisher={#Pub}
AppPublisherURL={#Url}
AppSupportURL={#Url}
AppUpdatesURL={#Url}
DefaultDirName={autopf}\{#Name}
DefaultGroupName={#Name}
DisableProgramGroupPage=yes
LicenseFile={#Root}\docs\安装许可协议.txt
OutputDir={#Root}
OutputBaseFilename=疲劳检测系统_Setup_v{#Ver}
SetupIconFile={#Root}\app-icon.ico
UninstallDisplayIcon={app}\app-icon.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x86compatible
ArchitecturesInstallIn64BitMode=x86compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ShowLanguageDialog=no
LanguageDetectionMethod=none

[Languages]
Name: "chinesesimp"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#PackDir}\launcher.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PackDir}\node\node.exe"; DestDir: "{app}\node"; Flags: ignoreversion
Source: "{#Root}\一键启动.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Root}\app-icon.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Root}\app-icon.png"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Root}\server\server.js"; DestDir: "{app}\server"; Flags: ignoreversion
Source: "{#Root}\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Root}\tools\fetch-vendor.js"; DestDir: "{app}\tools"; Flags: ignoreversion

Source: "{#Root}\web\index.html"; DestDir: "{app}\web"; Flags: ignoreversion
Source: "{#Root}\web\favicon.svg"; DestDir: "{app}\web"; Flags: ignoreversion
Source: "{#Root}\web\manifest.json"; DestDir: "{app}\web"; Flags: ignoreversion
Source: "{#Root}\web\sw.js"; DestDir: "{app}\web"; Flags: ignoreversion
Source: "{#Root}\web\css\*"; DestDir: "{app}\web\css"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Root}\web\js\*"; DestDir: "{app}\web\js"; Flags: ignoreversion recursesubdirs createallsubdirs
; 模型和 wasm 都在这里，大概 37M
Source: "{#Root}\web\vendor\*"; DestDir: "{app}\web\vendor"; Flags: ignoreversion recursesubdirs createallsubdirs

Source: "{#Root}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Root}\docs\安装许可协议.txt"; DestDir: "{app}\docs"; Flags: ignoreversion
Source: "{#Root}\docs\启动故障排查.md"; DestDir: "{app}\docs"; Flags: ignoreversion

[Icons]
Name: "{group}\{#Name}"; Filename: "{app}\{#Exe}"; WorkingDir: "{app}"; IconFilename: "{app}\app-icon.ico"
Name: "{group}\卸载 {#Name}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#Name}"; Filename: "{app}\{#Exe}"; WorkingDir: "{app}"; IconFilename: "{app}\app-icon.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\{#Exe}"; Description: "{cm:LaunchProgram,{#Name}}"; Flags: nowait postinstall skipifsilent; WorkingDir: "{app}"

[UninstallRun]
; 卸载前仅结束本安装目录下的进程，避免误杀用户其他 Node.js 进程
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""$app = [IO.Path]::GetFullPath('{app}'); Get-CimInstance Win32_Process | Where-Object {{ $_.ExecutablePath -and $_.ExecutablePath.StartsWith($app, [StringComparison]::OrdinalIgnoreCase) }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"""; Flags: runhidden; RunOnceId: "KillAppProcesses"

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
function InitializeSetup(): Boolean;
begin
  Result := True;
end;
