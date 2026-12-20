[README.md](https://github.com/user-attachments/files/36608529/README.md)
# 우리 반 아이돌 녹음실

초등 5학년 조별 아이돌 가요 녹음 웹앱. 서버 없이 GitHub Pages에서 동작합니다.
음원·영상·녹음은 업로드되지 않고 각 기기의 브라우저(IndexedDB)에만 저장됩니다.

## GitHub Pages에 올리기
1. GitHub에서 새 저장소(public)를 만든다.
2. 이 폴더의 파일을 모두(폴더 없이 한 곳에) 올린다 (Add file → Upload files).
3. Settings → Pages → Branch: `main` / `(root)` → Save.
4. 1~2분 뒤 `https://<아이디>.github.io/<저장소>/` 로 접속.

마이크는 https에서만 동작하므로 휴대폰 테스트는 GitHub Pages 주소로 하세요.

## 구조
- `setup.js` 교사 설정(곡·파일·오프셋·가사·타이밍·조·파트·JSON 백업)
- `select.js` 조 → 조원 → 파트 선택
- `record.js` 개인 녹음(가사 자동 스크롤, 카운트다운, MR+목소리 미리듣기, 지연 보정)
- `audio.js` 오디오 엔진(AudioWorklet 녹음, 구간 디코딩, WAV)
- `transfer.js` 녹음 내보내기/불러오기(ZIP), `zip.js` ZIP 쓰기/읽기
- `mix.js` 음원 합치기(MR+목소리, 크기·밀기·울림, WAV)
- `video.js` 영상 만들기(뮤비+합친 음원+이름별 색 자막, MP4/WebM)
- `store.js`, `db.js` 저장소
