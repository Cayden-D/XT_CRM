# PDF 中文字体

`NotoSansSC.ttf` 来源于 Google Fonts 的 Noto Sans SC，按 SIL Open Font License 1.1 分发；许可证见 `OFL-NotoSansSC.txt`。

来源：<https://github.com/google/fonts/tree/main/ofl/notosanssc>，原文件 `NotoSansSC[wght].ttf`。本项目通过 fontTools `instantiateVariableFont(font, {'wght': 400}, inplace=True)` 固定为 Regular 字重，供 PDFKit 嵌入中文和拉丁字符。没有使用操作系统的商业字体；服务器构建会随 `server/assets` 复制此文件。
