# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.0] - 2026-12-21

首个可用版本，已上线。

### Added

- **批量导入**：多选/拖入 `.md`；非 md（含 `.lnk` 快捷方式）、空文件、
  超 5MB、超 100 个分别明确拒绝并报原因（TRUNC-1 原则：不静默丢）
- **先看再导**：文件列表带行数/标题/代码块/表格统计；选中即渲染预览
  （IR → React 元素，全程无 innerHTML，笔记里的 HTML 不可能执行）
- **真 docx 导出**：`docx` 包生成 OOXML——标题进 Word 大纲（H1–H6）、
  真表格（表头底纹）、代码块灰底等宽、嵌套列表、引用左边线、超链接
- **批量打包**：JSZip 一键 zip 全部导出；同名覆盖重导
- **PDF 通道**：打印样式只输出预览区，浏览器另存 PDF
- 输出文件名清洗非法字符、保留中文
- 懒加载拆分：docx/jszip 不进首屏 chunk

### Fixed（开发中踩的坑）

- **marked Lexer 实例复用 → 跨次解析污染**（模块级单例改每次 new，
  core.test 第 2 个用例抓到）
- 测试断言自身错误：`#######`（7 个 #）按 CommonMark 是段落不是标题——改测试不改实现

### Technical

- 22 个单元测试（块级/内联/HTML 安全边界/导入分类/统计/文件名）
- 18 项端到端（内联 fixture，含 `.lnk`/空文件脏输入、zip 内容解包验证、XSS 断言、移动端）
- **Dogfood**：桌面 9 个真实笔记文件全量转换 9/9 通过，2 个 `.lnk` 正确拒绝

### Known Limitations

- 图片不嵌入 docx（占位文字标注）
- PDF 依赖浏览器打印，格式保真不如 docx
- 不做文件夹递归上传（File System Access API 移动端不兼容）
- 表格样式还原基础（无合并单元格支持）
