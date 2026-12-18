# Auto OAuth Desktop

基于 Electron 的多账号 OAuth 授权和短信接码工具。

## 启动

```bash
npm install
npm start
```

## 使用

1. 在“统一服务设置”中填写 CPA 地址、CPAMP Admin Key 或 CPA 管理密钥。设置对所有账号生效。
2. 在账号库中只保存每个账号的邮箱、密码和 2FA 地址。
3. 选择账号后点击“开始 CPA 授权”。授权窗口会在 Electron 中打开并自动填写登录信息。
4. 在“短信接码”中选择 HeroSMS 或 DogeSMS，填写对应 API Key，选择国家后获取号码。应用会轮询号码和验证码，并提供换号、完成订单和取消退款操作。

密码、管理密钥和短信 API Key 会以明文写入本机账号库，适用于仅在本机使用的场景。旧 Chrome 插件代码保存在 [`archive`](archive) 目录中。

## 验证

```bash
npm test
```
