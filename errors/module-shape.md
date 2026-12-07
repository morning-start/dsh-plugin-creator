---
id: module-shape
name: 拆成桶文件后能力消失
title: 把 tools/index.js 拆成「桶 + 子模块」，已经在跑的宿主仍握着旧绑定，工具无声消失
cause: link: 安装的插件从 profile 的 node_modules 解析，而宿主 HMR 刻意不监听 node_modules；改写入口模块的 import / export 结构后，旧进程不会重新求值
matches:
  - "skipping profile bundle"
  - "did not activate"
  - "Cannot find module"
location: 插件入口模块的 import / export 结构——典型是 tools/index.js 从单文件改成只转发 import 与 re-export 的桶
consequence: 工具与 skill 在宿主里整块消失，而且哪里都不报错；node --check 绿、import() 成功、沙盒里也一切正常，因此最容易被当成代码写坏了
fix: 改完模块结构就重启宿主；要验证就在沙盒里看（沙盒起的是新进程）。校验走 module-shape 规则
since: 0.7.0
applies-to: [plugin]
severity: broken
check: module-shape
---

# 拆成桶文件后能力消失

## 什么时候会踩

插件用 `link:` 装进某个 profile（`dsh plugin add link:<dir>`），然后你**改动了入口模块的 import / export 结构**——最典型的是把 1194 行的 `tools/index.js` 按职责拆成「桶文件 + 若干子模块」。

只有**结构**改动会踩。改一个函数体、改一个字符串、调一个判断，都是安全的：宿主内存里那份模块对象并不关心函数实现换了没有。

## 症状

宿主里本来好好的工具、skill，全部消失。而你会经历一段很像"代码写坏了"的排查：

```
node --check tools/index.js          # 绿
await import('..../tools/index.js')  # 成功，符号都在
沙盒里起一个新实例                     # 一切正常，工具全在
```

**没有一个检查会报错**，因为所有静态检查与沙盒读的都是**新**代码。坏的不是代码，是**那个宿主进程比你这次改动更早启动**。

## 为什么写的时候不报

link 装的插件，包名落在 `profiles/<name>/node_modules/<pkg>` 下。宿主的 HMR **刻意跳过 `node_modules`**（上游设计，见 [deepseek-harness#3056](https://github.com/deepseek-ai/deepseek-harness/discussions/3056)），所以它不会因为文件变化重新求值那个模块。

进程里已经求值过的模块对象留着旧的绑定集合；而桶文件把实际实现挪到了别处，旧对象既不会自动更新，也没有任何机制去回收它。于是「模块在，导出在，但宿主看不见」。

## 怎么查

先分清是哪种情况，别去读代码：

1. **宿主是什么时候启动的？** 和最后一次改动比。

   ```powershell
   (Get-Process -Id <宿主 pid>).StartTime
   ```

   改动晚于启动 → 十有八九就是它。

2. **沙盒里正常、桌面端不正常？** 那基本可以确定是模块代际问题，因为沙盒起的是新进程。

3. 校验入口是不是桶：

   ```
   dsh_project_check { path: '<插件目录>' }
   node scripts/check-project.mjs --only tools:module-shape
   ```

   `module-shape` 规则判的就是「入口有 import 或 re-export、却没有任何自己的声明」。

## 怎么修

**重启宿主。** 对 link 安装的插件，这是唯一的修复动作，改代码没用。

要减少这件事的成本：

- 改结构后就在沙盒里验证（`dsh_sandbox`），新进程不会被旧绑定骗到；
- 或者装热重载插件（`dsh-plugin-reloader` / `dsh-hot-reload`），它们专门处理这个缺口。

## 判据

**「改了代码」和「改了模块结构」是两件事。** 前者进程内可见，后者必须换代。桶文件是后者最典型的形状，所以 `module-shape` 拿它当判据：入口自己不声明任何东西，就说明实现在别处，旧进程接不上。