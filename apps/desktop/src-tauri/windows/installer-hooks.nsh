; Hooks into the installer Tauri generates (bundle.windows.nsis.installerHooks).

!macro NSIS_HOOK_POSTINSTALL
  ; Windows caches an exe's icon by path: without a refresh, shortcuts and pinned taskbar
  ; icons keep the previous version's icon after an update.
  Push $0
  ${DisableX64FSRedirection}
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
  Pop $0
  ${EnableX64FSRedirection}
  Pop $0
  ; SHCNE_ASSOCCHANGED with SHCNF_FLUSH: Explorer reloads the icons it shows.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend
