# stars-spark.github.io

Personal technical blog built with [Hugo](https://gohugo.io/) and [PaperMod](https://github.com/adityatelange/hugo-PaperMod), deployed automatically via GitHub Actions.

## Writing from iPad

Every commit pushed to `main` triggers GitHub Actions and updates `https://stars-spark.github.io/` in ~25 seconds.

1. **Pages CMS (recommended in iPad Safari)**:
   Open [app.pagescms.org](https://app.pagescms.org), sign in with GitHub, select `stars-spark/stars-spark.github.io`, and write posts with visual Markdown editing and direct photo uploads (`static/images/`). You can add it to the iPad Home Screen via Safari Share -> Add to Home Screen.
2. **GitHub Web / `github.dev` (zero third-party tools)**:
   Open this repo in Safari, go to `content/posts/`, tap **Add file -> Create new file**, write Markdown with YAML front matter, and commit.
3. **Native iPad Apps**:
   Pair **Obsidian** / **iA Writer** with **Working Copy** to write offline and push to `main`.

## Local Preview

```bash
hugo server -D
```
