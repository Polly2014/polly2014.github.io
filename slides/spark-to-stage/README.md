# Spark to Stage · 制作专题 v02

2026-11-30 的审阅版。参考 Studio 8《TRANSFORMATION》的章节式制作课：
https://vibehub.microsoft.com/app/shanying-leung-_0nhnt

## 入口

- 制作专题：`/slides/spark-to-stage/workshop.html`
- 兼容旧链接：`/slides/spark-to-stage/reveal.html`自动跳转专题页
- 目录地址：`/slides/spark-to-stage/`自动跳转专题页
- 既有附录：`/slides/spark-to-stage/handout.html`

七章依次讲成片、世界与人物、舞感、A→B接力、剪辑、音乐、高清与收工。扩展资料直接放在对应案例下面；完整原稿与新的练习话术有清楚区分。

专题可以放大图片、展开五份原稿、复制文字、按最终段落时码观看成片，以及比较两版音乐。视频手动加载，播放一条会暂停其他视频；弹窗关闭或按Escape时停止弹窗视频。

## 素材与来源

沿用33张WebP和8条现有Cloudflare视频，不新增视频上传、不调用付费生成、不修改生产定稿。`assets-manifest.json`继续记录原素材来源。

首页背景另从既有3840×2160母舞台原图导出`hero-stage-4k.webp`，保留原尺寸，避免用视频抽帧放大。桌面左侧标题、右侧空舞台；手机先看舞台，再看标题。出处与体积记录在清单的`hero_image`。

`prompts/`的五份TXT复制自制作项目原文件，供读者对照当时的任务；图号是原任务的素材顺序，新任务必须重新选择与绑定。A原稿包含后来剪掉的Feng出场，D原稿是该轮运动设计，最终D由两个输出选切。Prompt时码不构成模型执行保证。

“现在的视频跟老年人运动似的”“Feng晃了两次”“突然变小、泄气了”等引用来自本次用户对话；周围文字是制作过程的归纳，不伪造Agent逐字回复。

## 重建

在父网站仓库运行：

```powershell
python -X utf8 scripts/build-spark-to-stage-workshop.py
```

脚本读取本地制作原稿，生成专题HTML、介绍Markdown、Prompt副本及清单。`reveal.html`仅生成跳转页；不再维护演讲内容。CSS和JS直接编辑。不要用旧`build-copilot-dance-deck.py`重建新专题；它会生成27页旧结构并覆盖介绍页。

Zola serve运行时，构建验证使用独立输出目录，避免覆盖预览服务使用的public目录。

## 本地回退

改动前检查点：`d0a9a3d`，包含旧27页、压缩图片与现有网页引用，不含MP4。

本次新版另作一次本地提交。若要整体退回旧结构，先查看`git log`找到本次`slides: add narrative filmmaking workshop and compact talk`提交，再对该提交执行`git revert`；这保留后续其他工作的提交历史。旧27页文件已从网站删除，需要时从Git检查点恢复。

## 验证

- 旧演讲地址与目录地址的浏览器跳转已验证；列表标题、缩略图与按钮直接进入专题。
- 七章手机页面没有横向溢出；手机首页和练习区截图保存在本地QA目录。
- 图片弹窗、原稿展开、复制结果提示、章节导航、成片弹窗和按时码播放已在浏览器验证。
- 主定稿和音乐节选加载正常；音乐播放互斥，弹窗支持原定稿与定稿-B。
- 原33张压缩图片没有重新编码；旧27页文件与公开入口已删除，历史保存在Git。
- 页面没有自动付费或生成操作；本次仅本地提交，未push。

QA截图在`output/spark-to-stage-qa/`，不作为生产媒体。

2026-12-02：专题通过审阅；删除旧27页公开文件及入口，移除专题末尾的介绍、来源与参考说明页脚。

2026-12-02：统一为专题页。移除顶部与结尾演讲入口；旧reveal.html及目录URL自动跳转，列表通过workshop类型显示“进入制作专题”。旧18页内容可从Git历史恢复。
