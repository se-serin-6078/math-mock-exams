# 수학 모의고사

스캔된 문제집에서 페이지와 문항 번호로 문제를 찾아 입력 순서대로 시험지를 만드는 로컬 웹앱입니다.

## 실행

1. Windows에 Node.js 24, Poppler의 `pdftoppm`, Windows 한국어 OCR을 준비합니다.
2. 프로젝트 폴더에서 `node server.mjs`를 실행합니다.
3. 브라우저에서 [localhost:3847](http://127.0.0.1:3847/)을 엽니다. 첫 실행 시 생성되는 `data/access.json`의 `admin`은 관리자용, `student`는 응시자용입니다.

## 문제집 연결

PDF 두 권을 새 컴퓨터에 따로 복사하고 프로젝트의 `data/pdf-sources.json`을 작성합니다. 다음 경로는 예시입니다.

```json
{
  "renderer": "pdftoppm",
  "1": { "pages": 226, "path": "D:/workbooks/concept.pdf" },
  "2": { "pages": 192, "path": "D:/workbooks/practice.pdf" }
}
```

`pdftoppm`이 PATH에 없으면 `renderer`에 실행 파일의 절대 경로를 지정합니다. `1`은 개념완성, `2`는 반복수학입니다.

관리자 화면의 **새 시험 만들기**에서 문제집을 고르고 `76페이지 7번, 3번, 5번`처럼 입력합니다. 시험지를 인쇄하거나 등록할 수 있습니다. 기존 시험과 답안도 옮기려면 서버를 종료한 상태에서 `data/exams.sqlite`를 따로 복사합니다.

## Railway 배포

1. Railway에서 GitHub 저장소를 서비스로 연결합니다. 저장소 루트의 `Dockerfile`과 `railway.toml`로 Node.js 24, Poppler, 한국어 Tesseract OCR이 포함된 이미지를 빌드합니다.
2. 서비스에 볼륨을 추가하고 마운트 경로를 `/data`로 설정합니다. SQLite는 Railway의 `RAILWAY_VOLUME_MOUNT_PATH`에 저장됩니다. 서비스는 복제본 1개로 운영합니다.
3. **Variables**에서 `ADMIN_CODE`와 `STUDENT_CODE`를 서로 다른 무작위 값으로 설정합니다. 각 값은 영문·숫자·밑줄·하이픈으로 16~128자여야 합니다. 예를 들어 `openssl rand -hex 24`를 각각 실행해 값을 생성할 수 있습니다.
4. 배포가 성공하면 **Networking → Public Networking → Generate Domain**을 선택합니다. 생성된 HTTPS 주소와 학생 코드만 학생에게 전달합니다. 학생은 휴대폰 브라우저에서 주소를 열고 코드로 접속할 수 있습니다.

문제집 자동 추출을 사용하려면 관리자용 PDF 두 권을 Railway 볼륨에 비공개로 전송한 뒤, 볼륨에 `pdf-sources.json`을 작성합니다. 예를 들어 Railway SSH 세션에서 만료 시간이 짧은 비공개 다운로드 URL로 각 파일을 `/data`에 받을 수 있습니다. 위 JSON 예시의 `path`는 `/data/concept.pdf`, `/data/practice.pdf` 등 실제 절대 경로로 바꾸고 페이지 수를 맞춥니다. `renderer` 값은 `pdftoppm`을 사용합니다.

Linux에서 Docker 없이 실행할 때 자동 추출에 필요한 패키지는 `poppler-utils`, `python3-pil`, `tesseract-ocr`, `tesseract-ocr-kor`, `tesseract-ocr-eng`입니다. 로컬의 데이터를 분리하려면 서버 시작 시 `DATA_DIR`을 지정할 수 있습니다.
