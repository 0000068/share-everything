import assert from "node:assert/strict";
import navigation from "../../server/category-navigation.js";
import shared from "../../js/notion-content-shared.js";
import { parseHtml, findElement, findMetaByName, findMetaByProperty } from "../lib/html-rewriter.mjs";

function textContent(node) {
  return node?.nodeName === "#text" ? node.value : (node?.childNodes || []).map(textContent).join("");
}

function content(node) {
  return node?.attrs?.find((attr) => attr.name === "content")?.value;
}

export function checkSiteBrand({ config = {}, siteName, indexHtml, blogHtml, postHtml, manifest }) {
  const brand = shared.getSitePresentation({ ...config, siteName });
  const { featuredName, featuredLabel, featuredEmoji } = navigation.normalizeCategoryNavigationConfig(config.categoryNavigation);
  const titleFor = (key, title = "") => shared.formatSiteTitle(brand.titles[key], { siteName, title });
  for (const [page, html, title, ogTitle] of [
    ["index", indexHtml, titleFor("home"), titleFor("home")],
    ["blog", blogHtml, titleFor("blog", "总览"), titleFor("blog", "总览")],
    ["post", postHtml, titleFor("post", "文章"), siteName],
  ]) {
    const doc = parseHtml(html);
    assert.equal(textContent(findElement(doc, (node) => node.tagName === "title")), title, `${page} title`);
    assert.equal(content(findMetaByProperty(doc, "og:title")), ogTitle, `${page} og:title`);
    assert.equal(content(findMetaByProperty(doc, "og:image:alt")), siteName, `${page} image alt`);
    for (const name of ["application-name", "apple-mobile-web-app-title"]) {
      assert.equal(content(findMetaByName(doc, name)), siteName, `${page} ${name}`);
    }
    assert.equal(content(findMetaByName(doc, "theme-color")), brand.themeColor);
    if (config.categoryNavigation) {
      const root = findElement(doc, node => node.tagName === "html");
      for (const [key, value] of [["name", featuredName], ["title", featuredLabel], ["emoji", featuredEmoji]]) {
        assert.equal(root.attrs.find(attr => attr.name === `data-featured-${key}`)?.value, value, `${page} featured ${key}`);
      }
    }
    if (page === "index") {
      if (config.categoryNavigation) {
        const link = findElement(doc, node => node.attrs?.some(attr => attr.name === "data-featured-link"));
        const href = new URL(link.attrs.find(attr => attr.name === "href").value, "https://fixture.invalid");
        assert.equal(href.searchParams.get("category"), featuredName);
        assert.equal(href.searchParams.get("view"), ["全部", "收藏"].includes(featuredName) ? "category" : null);
        assert.equal(link.attrs.find(attr => attr.name === "aria-label").value, featuredLabel);
        assert.equal(textContent(findElement(link, node => node.attrs?.some(attr => attr.name === "data-featured-label"))), featuredLabel);
      }
      assert.equal(textContent(findElement(doc, (node) => node.tagName === "h1")), siteName, "home heading");
      assert.equal(content(findMetaByName(doc, "description")), [siteName, brand.subtitle].filter(Boolean).join(" — "), "home description");
    }
  }
  assert.equal(manifest.name, siteName, "manifest name");
  assert.equal(manifest.short_name, brand.shortName, "manifest short name");
}
