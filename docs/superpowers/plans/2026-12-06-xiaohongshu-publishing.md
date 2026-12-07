# 小红书图文发布 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task by task.

**Goal:** 让登录用户从新闻后台向自己绑定的小红书账号提交图文笔记。

**Architecture:** 使用现有认证、SQLite 和 Playwright。在小红书模块内分别处理账号和提交记录、创作平台页面交互，以及后台选稿和预览。

**Tech Stack:** Express、SQLite、React、Playwright、Jest。

## 1. 账号与发布记录

- [ ] 为普通用户的账号归属、跨用户访问拒绝、默认账号切换和解绑编写路由测试。
- [ ] 在 `backend/src/db.js` 添加账号与发布记录表，在 `backend/src/routes/xiaohongshu.js` 接入现有认证并注册到 `backend/src/app.js`。
- [ ] 测试同一账号和稿件并发提交时只获得一次提交资格。记录提交前失败、提交后待核对和平台已接受，保留待核对稿件的提交锁。

## 2. 创作服务平台

- [ ] 使用普通账号查看创作平台登录、账号标识、图文上传、正文和发布结果页面。验证登录后的身份标识在不同会话中稳定。
- [ ] 在 `backend/src/services/xiaohongshuBrowser.js` 实现按绑定账号隔离的会话、扫码状态、身份核对、图文上传和提交。点击前保存状态，点击后仅依据明确回执确认提交。遇到平台验证暂停。
- [ ] 用本地页面重放平台界面的关键状态，验证身份不匹配、账号失效、上传失败、成功回执和回执超时。

## 3. 发布界面与验证

- [ ] 在新闻联播入口接入普通用户的小红书发布页，复用已有新闻选择和 API 客户端。支持账号管理、编辑图文、选择目标账号和查看提交记录。
- [ ] 运行后端测试和前端构建，用普通账号验证扫码、上传和发布结果。真实公开提交使用明确授权的测试稿件。
