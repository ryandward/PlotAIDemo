# Eval cases

The questions the agent is scored on. The "click" cases are the exact text a view sends when one of its marks is clicked, captured from the app. The "typed" cases are questions written for the eval.

| id | view | kind |
|---|---|---|
| expr-corr-ovary-lung | expression | click |
| expr-gene-slc10a1 | expression | click |
| expr-gene-slc22a6 | expression | click |
| expr-focus-kidney | expression | click |
| hist-k27me3-lung | histones | click |
| hist-k4me1-spleen | histones | click |
| chrom-enhwk-kidney | chromatin | click |
| chrom-enhpd-pancreas | chromatin | click |
| chrom-quies-mammary | chromatin | click |
| locus-quies-kidney | locus | click |
| locus-tssa-cerebellum | locus | click |
| locus-se-mammary | locus | click |
| var-osteoarthritis | variants | click |
| var-t2d | variants | click |
| var-neutrophil | variants | click |
| cons-expressed-in-all | conservation | click |
| cons-tsdmr-ovary | conservation | click |
| cons-cluster1-kidney | conservation | click |
| cons-cluster3-pancreas | conservation | click |
| typed-colon-tsswk | typed | typed |
| typed-alike-tissues | typed | typed |
| typed-k27ac-se | typed | typed |
| typed-quies-fragmentation | typed | typed |
| typed-cerebellum-cortex | typed | typed |
| typed-gfap-chromatin | typed | typed |

## expr-corr-ovary-lung

```
Ovary × Lung shows r=-0.08. (Context: viewing a strict slice of ~80 highly tissue-specific markers, FPKM ≥100, ≥p90.) Broadly, why are these tissues anti-correlated? Dig into shared or divergent biology: chromatin states, super-enhancers, methylation.
```

## expr-gene-slc10a1

```
Look at SLC10A1.
Expression across all tissues: Cerebellum: 0 FPKM, Cortex: 0 FPKM, Colon: 0 FPKM, Kidney: 0 FPKM, Liver: 325 FPKM, Lung: 0 FPKM, Mammary Gland: 0 FPKM, Ovary: 0 FPKM, Pancreas: 0 FPKM, Spleen: 0 FPKM, Stomach: 0 FPKM.
Top tissue: Liver (z=3.0). Tissue of interest: Colon (0 FPKM, z=-0.3).
Explain what this pattern means biologically. Compare to previous findings if any.
```

## expr-gene-slc22a6

```
Look at SLC22A6.
Expression across all tissues: Cerebellum: 1 FPKM, Cortex: 1 FPKM, Colon: 1 FPKM, Kidney: 408 FPKM, Liver: 0 FPKM, Lung: 0 FPKM, Mammary Gland: 0 FPKM, Ovary: 0 FPKM, Pancreas: 0 FPKM, Spleen: 0 FPKM, Stomach: 0 FPKM.
Top tissue: Kidney (z=3.0). Tissue of interest: Cortex (1 FPKM, z=0.1).
Explain what this pattern means biologically. Compare to previous findings if any.
```

## expr-focus-kidney

```
Focus tissue: Kidney (KI). What makes this tissue's regulatory landscape distinctive? Compare its super-enhancers, chromatin states, and methylation patterns to other tissues.
```

## hist-k27me3-lung

```
Let's examine H3K27me3 (Polycomb repression) in Lung.
Peak count: 29,372, mean peak size: 298 bp, replicate Pearson r: 0.220, total reads: 130.0M.
What does this H3K27me3 profile tell us about Lung? How does peak count relate to the tissue's known biology?
```

## hist-k4me1-spleen

```
Let's examine H3K4me1 (Enhancers, primed and active) in Spleen.
Peak count: 32,709, mean peak size: 301 bp, replicate Pearson r: 0.290, total reads: 142.1M.
What does this H3K4me1 profile tell us about Spleen? How does peak count relate to the tissue's known biology?
```

## chrom-enhwk-kidney

```
In Kidney, the chromatin state Weak Enhancer (EnhWk, Enhancer) covers 3% of the genome: 69.89 Mb in 83,798 segments.
How does that compare with the other tissues, and what does it say about this tissue's regulatory landscape?
```

## chrom-enhpd-pancreas

```
In Pancreas, the chromatin state Poised Enhancer (EnhPd, Enhancer) covers 3% of the genome: 70.58 Mb in 86,983 segments.
How does that compare with the other tissues, and what does it say about this tissue's regulatory landscape?
```

## chrom-quies-mammary

```
In Mammary Gland, the chromatin state Quiescent/Low (Quies, Other) covers 91% of the genome: 2116.3 Mb in 244,770 segments.
How does that compare with the other tissues, and what does it say about this tissue's regulatory landscape?
```

## locus-quies-kidney

```
At chr9:18,546,200-18,556,000 near GFAP, Kidney carries the chromatin state Quiescent/Low (Quies) over 9.8 kb. What state do the other tissues carry at this position, and what does the difference suggest about tissue-specific regulation here?
```

## locus-tssa-cerebellum

```
At chr9:18,585,600-18,587,000 near GFAP, Cerebellum carries the chromatin state Active TSS (TssA) over 1.4 kb. What state do the other tissues carry at this position, and what does the difference suggest about tissue-specific regulation here?
```

## locus-se-mammary

```
Mammary Gland has a super-enhancer at chr9:18,534,184-18,578,892 near GFAP, 44.7 kb long. Which genes does it overlap or sit beside, and are they expressed specifically in this tissue?
```

## var-osteoarthritis

```
Human GWAS variants for "Other and nspecified osteoarthritis" (Connective-tissue, Disease, 2017) were not significantly enriched in the dog's tissue-specific regulatory elements. Which tissues would you expect to carry that signal, and what does the result say about how well dog regulatory annotation transfers to this human trait?
```

## var-t2d

```
Human GWAS variants for "Type 2 diabetes" (Endocrine, Disease, 2018) were significantly enriched in the dog's tissue-specific regulatory elements. Which tissues would you expect to carry that signal, and what does the result say about how well dog regulatory annotation transfers to this human trait?
```

## var-neutrophil

```
Human GWAS variants for "Neutrophil count" (Immunological, Non-disease, 2016) were significantly enriched in the dog's tissue-specific regulatory elements. Which tissues would you expect to carry that signal, and what does the result say about how well dog regulatory annotation transfers to this human trait?
```

## cons-expressed-in-all

```
8,536 genes (26% of 33,347) fall in the "Expressed In All" expression category. What defines this category, what kinds of genes land in it, and how does its size compare with what is seen in human and mouse tissue atlases?
```

## cons-tsdmr-ovary

```
Ovary has 2,788 hypomethylated and 385 hypermethylated tissue-specific differentially methylated regions (TsDMRs, 100 bp). Why would this tissue lean that way, and which genes or regulatory elements do its TsDMRs sit near?
```

## cons-cluster1-kidney

```
Tissue-specific gene cluster 1 (223 genes) has a mean expression z-score of -0.22 in Kidney. Which tissue does this cluster characterize, what are its most representative genes, and what biology do they share?
```

## cons-cluster3-pancreas

```
Tissue-specific gene cluster 3 (242 genes) has a mean expression z-score of -0.54 in Pancreas. Which tissue does this cluster characterize, what are its most representative genes, and what biology do they share?
```

## typed-colon-tsswk

```
What does TssWk coverage say about colon?
```

## typed-alike-tissues

```
Which tissues are most alike in how their genome is divided among chromatin states?
```

## typed-k27ac-se

```
Does H3K27ac peak count track the number of super-enhancers across tissues?
```

## typed-quies-fragmentation

```
How does quiescent coverage relate to how fragmented the genome is in each tissue?
```

## typed-cerebellum-cortex

```
What separates cerebellum from cortex?
```

## typed-gfap-chromatin

```
Is GFAP expression explained by the chromatin state over the gene in each tissue?
```
