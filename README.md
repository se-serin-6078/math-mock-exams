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
