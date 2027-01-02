/*
 * Shared injection logic used by BOTH the CLI (inject.js) and the browser web
 * tool. Pure and zip-library-agnostic: it works on names + decoded text, so the
 * caller owns unzip/zip (Node fflate vs browser fflate).
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SIGInjectorCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MARKER = 'SIG-INJECTED';

  function guardVersion(guardSource) {
    return (guardSource.match(/VERSION\s*=\s*'([^']+)'/) || [null, '0'])[1];
  }

  // Escape non-ASCII to \uXXXX so the injected code is pure ASCII and survives
  // being written back into a non-UTF-8 (e.g. windows-1252) page uncorrupted.
  function asciiEscape(s) {
    return s.replace(/[^\x00-\x7F]/g, function (c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
  }

  // Decode a page without damaging it. Older SCORM courses are often
  // windows-1252; decoding those as UTF-8 destroys accented letters. Returns
  // { text, latin1 } — re-encode with the same `latin1` flag — or null for
  // UTF-16 (left untouched). `strFromU8` is fflate's (supports a latin1 arg).
  function decodePage(u8, strFromU8) {
    if ((u8[0] === 0xFF && u8[1] === 0xFE) || (u8[0] === 0xFE && u8[1] === 0xFF)) return null; // UTF-16 BOM
    try { new TextDecoder('utf-8', { fatal: true }).decode(u8); return { text: strFromU8(u8), latin1: false }; }
    catch (e) { return { text: strFromU8(u8, true), latin1: true }; }   // byte-for-byte latin1
  }

  function buildInjection(guardSource, cfg) {
    // The slash in the closing tags is escaped (<\/script>) so this file can
    // itself be inlined into an HTML page without the parser ending early;
    // at runtime the escape is a no-op and real closing tags are produced.
    return (
      '\n<!--' + MARKER + ' v' + guardVersion(guardSource) + '-->\n' +
      '<script>window.__SCORM_GUARD_CONFIG=' + JSON.stringify(cfg) + ';<\/script>\n' +
      '<script>/*! SCORM Guard */\n' + guardSource + '\n<\/script>\n'
    );
  }

  // Matches a previously-injected block (marker comment + config script + guard
  // script), for both the current "SCORM Guard" and the older "SCORM Integrity
  // Guard" banners — so re-protecting an already-guarded course UPDATES it.
  var STRIP = /\n?<!--SIG-INJECTED[\s\S]*?\/\*! SCORM (?:Integrity )?Guard \*\/[\s\S]*?<\/script>\s*/ig;

  function stripInjection(html) { return html.replace(STRIP, ''); }

  function injectHtml(html, injection) {
    // If the page is already protected, remove the old guard first and re-inject
    // the current version (keeps exactly one copy; applies any updates).
    var wasInjected = html.indexOf(MARKER) !== -1;
    if (wasInjected) {
      html = stripInjection(html);
      if (html.indexOf(MARKER) !== -1) return { html: html, injected: false, reason: 'already protected (could not update)' };
    }
    var m = html.match(/<head[^>]*>/i);
    if (m) { var a = m.index + m[0].length; return { html: html.slice(0, a) + injection + html.slice(a), injected: true, updated: wasInjected, where: 'after <head>' }; }
    m = html.match(/<html[^>]*>/i);
    if (m) { var b = m.index + m[0].length; return { html: html.slice(0, b) + injection + html.slice(b), injected: true, updated: wasInjected, where: 'after <html>' }; }
    return { html: injection + html, injected: true, updated: wasInjected, where: 'prepended' };
  }

  function parseManifestHrefs(xml) {
    var out = [], re = /href\s*=\s*["']([^"']+)["']/gi, m;
    while ((m = re.exec(xml))) {
      var href = m[1].split('?')[0].split('#')[0].replace(/^\.\//, '');
      if (/\.html?$/i.test(href)) out.push(decodeURIComponent(href));
    }
    return out;
  }

  function isHtml(name) { return /\.html?$/i.test(name); }
  function norm(p) { return p.replace(/^\.?\//, '').toLowerCase(); }
  function basename(p) { return p.split('/').pop(); }

  // names: array of file paths in the package. manifestText: imsmanifest.xml
  // contents or null. Returns the subset of HTML names to inject into.
  function collectTargets(names, manifestText, manifestOnly) {
    var htmlNames = names.filter(isHtml);
    if (!manifestOnly || !manifestText) return htmlNames;
    var hrefs = parseManifestHrefs(manifestText).map(norm);
    if (!hrefs.length) return htmlNames;
    var picked = htmlNames.filter(function (k) {
      var nk = norm(k);
      return hrefs.some(function (h) {
        return nk === h || nk.indexOf('/' + h) === nk.length - h.length - 1 ||
               h.indexOf('/' + nk) === h.length - nk.length - 1 || basename(nk) === basename(h);
      });
    });
    return picked.length ? picked : htmlNames;
  }

  return {
    MARKER: MARKER,
    guardVersion: guardVersion,
    asciiEscape: asciiEscape,
    decodePage: decodePage,
    buildInjection: buildInjection,
    injectHtml: injectHtml,
    stripInjection: stripInjection,
    parseManifestHrefs: parseManifestHrefs,
    collectTargets: collectTargets
  };
});
