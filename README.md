# 문서도우미 (DocHelper)

병원 PC 안에서만 동작하는 엑셀·문서 도우미. 한 대화창에서 엑셀과 문서(워드, 한글, PDF, TXT) 내용을 묻고(“내과 환자 몇 명이야?”), 고치고, 글쓰기를 맡긴다. AI는 작업 계획만 만들고 계산과 수정은 앱이 한다. 글 문서는 AI가 읽고 답하되 근거가 된 원문을 함께 보여 준다. 질문은 파일을 바꾸지 않으며, 수정은 미리보기를 거쳐 새 파일로 저장한다.

**내려받기**: [Windows](https://github.com/yyytae0/doc-helper/releases/latest/download/DocHelper-Setup.exe) · [Mac (Apple Silicon)](https://github.com/yyytae0/doc-helper/releases/latest/download/DocHelper-mac.dmg)

AI 파일은 앱을 처음 켤 때 고른 것만 받는다. 그때를 빼면 인터넷을 쓰지 않으며, 엑셀 내용과 요청은 PC 밖으로 보내지 않는다.

- [기획서](docs/PLAN.md) · [작업 현황](docs/TASKS.md) · [병원 확인서](docs/HOSPITAL-CHECK.md) · [사용 설명서](docs/USER-GUIDE.md)

## 개발

Node.js 22 이상과 macOS(Apple Silicon) 또는 Windows 10 이상(64비트)이 필요하다.

```sh
npm install
npm run assets     # AI 실행기와 모델 내려받기 (약 8.5GB, 해시 확인)
npm run dev        # 개발 실행
npm test           # 엑셀 처리와 계획 검사 테스트
```

| 명령 | 하는 일 |
|---|---|
| `npm run eval -- standard --set final` | 모델 정확도 측정. `light` 또는 `standard`, `main`·`holdout`·`used`·`questions`·`followups`·`final`, `--cpu` |
| `npm run licenses` | 오픈소스 라이선스 문서 모으기 (의존성을 바꾼 뒤 실행) |
| `npm run dist:win`, `npm run dist:mac` | 설치 파일 만들기. 하나만 다시 만들어도 `dist`의 다른 파일은 남는다 |
| `npm run usb` | `dist/usb/DocHelper`에 USB용 폴더 만들기 |
| `node tests/e2e.mjs <폴더> <light\|standard> [앱 실행 파일]` | 실제 앱으로 설치부터 저장까지 확인. `npm run build` 뒤 실행 |

## AI 정확도 시험

`eval/docs`, `eval/docsFinal`, `eval/excel` 브랜치에 올리면 GitHub의 Windows 컴퓨터에서 두 모델을 나눠 시험한다. 묶음은 `eval/suites.json`에 있다. `test/` 브랜치에 올리면 공개하지 않고 설치와 앱 시험만 한다.

## 배포

`main`에 올리면 GitHub Actions가 Windows에서 설치, 실행, 삭제까지 시험한다. `package.json`의 버전과 같은 태그(`v0.1.0`)를 올리면 시험을 통과한 설치 파일이 릴리스에 공개된다.

## 구조

| 위치 | 역할 |
|---|---|
| `src/core` | 엑셀 읽기·쓰기(`workbook.ts`), 글 문서 읽기(`document.ts`, `hwp.ts`, `pdf.ts`), 작업 정의(`plan.ts`), 실행(`engine.ts`), AI 안내문(`prompt.ts`) |
| `src/ai` | AI 실행기 관리(`llama.ts`), 계획 생성과 검사(`planner.ts`), 문서 질문과 요약(`reader.ts`) |
| `src/main`, `src/preload`, `src/renderer` | Electron 앱 |
| `resources/catalog.json` | 제공 모델, 해시, 추천 메모리 |
| `eval` | 시험 요청과 측정 도구 |

## 지킬 것

- 실제 환자 파일을 저장소나 시험에 쓰지 않는다. `tests/fixtures`는 모두 가짜 데이터다.
- 로그에 파일명, 셀 값, 요청 문장을 남기지 않는다.
- 엑셀 파일은 바꾼 부분만 고쳐 쓴다. 모르는 요소는 그대로 둔다.
- 앱 이름(`productName`)에 한글을 쓰지 않는다. Mac에서 실행 직후 종료된다.
