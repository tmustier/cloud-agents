FROM --platform=linux/amd64 debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bash ca-certificates curl git gh jq less nodejs npm procps python3 python3-pip python3-venv ripgrep unzip zstd \
 && rm -rf /var/lib/apt/lists/*
# What the skills in skills.json run.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      fonts-dejavu-core fonts-liberation libreoffice-calc-nogui libreoffice-impress-nogui libreoffice-writer-nogui \
      pandoc poppler-utils python-is-python3 qpdf tesseract-ocr zip \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir --break-system-packages \
      defusedxml lxml 'markitdown[docx,xlsx]' openpyxl pandas pdf2image pdfplumber pillow pypdf pypdfium2 pytesseract reportlab \
 && npm install --global docx pdf-lib \
 && npm cache clean --force \
 && ln -s "$(npm root --global)" /node_modules
COPY skills /opt/skills
COPY pi-env /usr/local/bin/pi-env
COPY kb /usr/local/bin/kb
RUN mkdir -p /workspace && git config --system init.defaultBranch main
WORKDIR /workspace
