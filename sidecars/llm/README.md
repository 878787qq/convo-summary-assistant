# 本地模型目录

桌面枢纽默认使用 llama.cpp 兼容的 GGUF 模型完成摘要、抽取与问答。模型文件不随安装包分发，请由用户下载后放入本目录并在设置中选择。

推荐配置：

- 摘要与抽取：Qwen2.5-7B-Instruct-Q4_K_M.gguf
- 低配设备：Qwen2.5-3B-Instruct-Q4_K_M.gguf
- 嵌入模型：bge-small-zh-v1.5（转换为本地运行时支持的格式）

启动参数示例：

```bash
llama-server -m Qwen2.5-7B-Instruct-Q4_K_M.gguf --port 8081 --ctx-size 8192 --n-gpu-layers 24
```

所有模型调用默认在本机完成。云端模型必须显式授权，并在调用前展示最小必要内容与脱敏选项。
