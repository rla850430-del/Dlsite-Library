# Third-Party Notices

DLsite Library 자체 코드는 루트의 `LICENSE`(MIT License)를 따릅니다.
이 프로젝트는 아래 제3자 오픈소스 소프트웨어를 사용하며, 설치 프로그램(EXE)을 배포할 때는 설치 폴더의 `licenses/` 폴더에 전체 라이선스 문구가 함께 포함됩니다.

## 설치 프로그램에 포함되는 구성요소

| 구성요소 | 버전 | 라이선스 | 전체 문구 |
|---|---|---|---|
| Node.js (`runtime\node.exe`, 내부 서드파티 고지 포함) | 26.15.1 | MIT (포함된 구성요소는 각 라이선스) | `licenses/node-LICENSE.txt` |
| sharp | 0.35.6 | Apache-2.0 | `licenses/sharp-LICENSE.txt` |
| @img/sharp-win32-x64 (libvips 포함, 수정하지 않은 공식 바이너리) | 0.35.6 | Apache-2.0 AND LGPL-3.0-or-later | `licenses/sharp-win32-x64-LICENSE.txt`, `licenses/LGPL-3.0.txt` |
| React / ReactDOM | 18.3.1 | MIT | `licenses/react-LICENSE.txt`, `licenses/react-dom-LICENSE.txt` |
| scheduler | 0.23.2 | MIT | `licenses/scheduler-LICENSE.txt` |
| React Router / React Router DOM | 6.30.6 | MIT | `licenses/react-router-LICENSE.txt`, `licenses/react-router-dom-LICENSE.txt` |
| SQLite (FTS5 포함, Node.js 내장 `node:sqlite`) | Node.js 번들판 | Public Domain | — |

- @img/sharp-win32-x64 는 libvips(https://github.com/libvips/libvips, LGPL-3.0-or-later)를 포함한 sharp 공식 사전 빌드 바이너리입니다. 수정하지 않은 바이너리를 그대로 사용하며, libvips 소스는 위 저장소에서 받을 수 있습니다.
- Node.js 라이선스 파일에는 Node.js 에 포함된 V8, OpenSSL, ICU, zlib 등 서드파티 구성요소의 라이선스 고지가 함께 들어 있습니다.

## 빌드 도구 (배포물에 미포함)

- Inno Setup 6 (Inno Setup License) — 설치 프로그램 생성 도구. Inno Setup 으로 생성한 설치 프로그램은 자유롭게 배포할 수 있습니다.
- Vite (MIT), TypeScript (Apache-2.0), @vitejs/plugin-react (MIT), @types/react / @types/react-dom (MIT) — 프런트엔드 빌드·타입 검사용 개발 의존성.
