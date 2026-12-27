# Chinese search quality / 中文搜索质量 / 中文搜尋品質

## English

Run `node scripts/evaluate-search-quality.mjs` from the repository root. The
fixture is deterministic and uses fixed concept vectors so ranking weights can
be compared without a macOS NaturalLanguage model. It measures eight queries
and thirteen candidate files at Recall@5 and MRR@5. The production Rust test
suite remains the authority for SQLite refresh, vector invalidation and the
real embedding adapter.

The current run produced the following values.

```text
queries=8, candidates=13, k=5, weights=semantic 0.75 + keyword 0.25
before semantic-only Recall@5=100.0% MRR@5=0.833
after hybrid        Recall@5=100.0% MRR@5=1.000
```

## 简体中文

在仓库根目录运行 `node scripts/evaluate-search-quality.mjs`。评测集使用
固定概念向量，因此无需 macOS NaturalLanguage 模型也能复现排序权重对比。
它包含 8 条查询和 13 个候选文件，统计 Recall@5 和 MRR@5。SQLite 刷新、
向量失效和真实嵌入适配器仍以 Rust 测试为准。

当前运行结果如下。

```text
查询=8，候选文件=13，k=5，权重=语义 0.75 + 关键词 0.25
混合前（仅语义）Recall@5=100.0% MRR@5=0.833
混合后             Recall@5=100.0% MRR@5=1.000
```

## 繁體中文

在儲存庫根目錄執行 `node scripts/evaluate-search-quality.mjs`。評測集使用
固定概念向量，因此不需要 macOS NaturalLanguage 模型也能重現排序權重比較。
它包含 8 條查詢和 13 個候選檔案，統計 Recall@5 和 MRR@5。SQLite 更新、
向量失效和真實嵌入適配器仍以 Rust 測試為準。

目前執行結果如下。

```text
查詢=8，候選檔案=13，k=5，權重=語意 0.75 + 關鍵詞 0.25
混合前（僅語意）Recall@5=100.0% MRR@5=0.833
混合後             Recall@5=100.0% MRR@5=1.000
```
