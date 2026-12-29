; 앱을 지울 때 수 GB짜리 AI 파일과 설정도 함께 지운다. 업데이트할 때는 남긴다.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$APPDATA\hospital-doc-helper"
  ${endIf}
!macroend
