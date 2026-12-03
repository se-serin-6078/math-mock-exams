FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils python3-pil tesseract-ocr tesseract-ocr-kor tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server.mjs index.html scan-questions.py ./

ENV HOST=0.0.0.0
EXPOSE 3847
CMD ["node", "server.mjs"]
