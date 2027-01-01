; 安装界面的样子：字体、页眉图标靠右、欢迎页说明。文字在 chinese.nsh 和 english.nsh。
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEPAGE_TITLE "$(pharnessWelcome)"
!define MUI_WELCOMEPAGE_TEXT "$(pharnessIntro)"
SetFont /LANG=1033 "Segoe UI" 9
SetFont /LANG=2052 "Microsoft YaHei UI" 9

; 借这个位置改底部那行小字，不显示打包工具的名字。
!macro NSIS_HOOK_PREFINISHPAGE
  BrandingText "Pharness ${VERSION}"
!macroend
