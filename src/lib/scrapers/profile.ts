import {
  parseHtml,
  getTagName,
  getAttr,
  hasClass,
  getParent,
  getDescendants,
  findFirst,
  getText,
  getOwnText,
  findAncestor,
  findClosest,
  findPrevSibling,
  type HtmlElement,
} from './html-parser';
import {
  ERP_URL,
  ERP_ENDPOINTS,
  ScraperSession,
  arrayToJar,
  fetchWithJar,
  checkRateLimitText,
} from './http-jar';

export async function fetchProfileData(session: ScraperSession) {
  const jar = arrayToJar(session.cookies);
  const res = await fetchWithJar(ERP_ENDPOINTS['profile'], jar, {
    method: 'GET',
    extraHeaders: { Origin: ERP_URL, Referer: ERP_URL },
  });
  const html = await res.text();
  checkRateLimitText(html);
  if (html.includes('id="login-form"'))
    throw new Error('Session expired or invalid ERP route.');

  const tabUrls = new Map<string, string>();
  const doc = parseHtml(html);

  const isTabContainer = (el: HtmlElement): boolean =>
    getTagName(el) === 'li' ||
    hasClass(el, 'nav') ||
    hasClass(el, 'tabs') ||
    hasClass(el, 'ui-tabs-nav') ||
    hasClass(el, 'tab-pane') ||
    hasClass(el, 'panel');

  for (const a of getDescendants(doc, (el) => getTagName(el) === 'a')) {
    const href = getAttr(a, 'href');
    const text = getText(a).trim();
    if (
      href &&
      href.includes('index.php?r=') &&
      !href.includes('viewprofileindi')
    ) {
      if (findAncestor(a, isTabContainer)) {
        tabUrls.set(href, text || 'Unknown Tab');
      }
    }
  }

  const scriptRegex1 =
    /'([^']+)'\s*:\s*\{\s*'ajax'\s*:\s*'(\/index\.php\?r=[^']+)'/gi;
  let match1;
  while ((match1 = scriptRegex1.exec(html)) !== null) {
    if (!match1[2].includes('viewprofileindi')) {
      tabUrls.set(match1[2].replace('&amp;', '&'), match1[1]);
    }
  }

  const scriptRegex2 = /'url'\s*:\s*'(\/index\.php\?r=[^']+)'/gi;
  let match2;
  while ((match2 = scriptRegex2.exec(html)) !== null) {
    if (!match2[1].includes('viewprofileindi')) {
      const u = match2[1].replace('&amp;', '&');
      if (!tabUrls.has(u)) {
        tabUrls.set(u, 'Unknown Tab');
      }
    }
  }

  const entries = Array.from(tabUrls.entries());
  const BATCH_SIZE = 3;
  const tabHtmls: { name: string; html: string }[] = [];

  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    if (i > 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const batch = entries.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async ([url, name]) => {
        try {
          const tabRes = await fetchWithJar(
            new URL(url, ERP_URL).href,
            jar,
            {
              method: 'GET',
              extraHeaders: {
                Origin: ERP_URL,
                Referer: ERP_ENDPOINTS['profile'],
                'X-Requested-With': 'XMLHttpRequest',
              },
              signal: AbortSignal.timeout(3500),
            }
          );
          return { name, html: await tabRes.text() };
        } catch {
          return { name, html: '' };
        }
      })
    );
    tabHtmls.push(...batchResults);
  }

  const allPages = [{ name: 'Personal Information', html }, ...tabHtmls];

  return { success: true, data: parseProfileData(allPages) };
}

function parseProfileData(pages: { name: string; html: string }[]) {
  const mainHtml = pages[0].html;
  const mainDoc = parseHtml(mainHtml);
  const text = getText(mainDoc);

  const data: Record<string, unknown> = {
    name: '',
    universityId: '',
    photoUrl: '',
    success: true,
  };

  const profileBg = findFirst(mainDoc, (el) => hasClass(el, 'profile_bg'));
  let name = '';
  if (profileBg) {
    const nameEls = getDescendants(
      profileBg,
      (el) =>
        getTagName(el) === 'h4' && !getText(el).includes('Student Profile')
    );
    name =
      nameEls
        .map((el) => getText(el))
        .join('')
        .trim() || getOwnText(profileBg).trim();
  }

  if (!name || name.length < 3) {
    const welcomeMatch = text.match(
      /(?:Welcome|Hello|Name)[\s:-]*([A-Za-z\s]{4,40})(?:\s|\||$)/i
    );
    if (welcomeMatch) name = welcomeMatch[1].trim();
  }
  if (name) data.name = name.replace(/University ID.*/i, '').trim();

  const uidMatch = text.match(/University\s*ID\s*[:\s]*(\d+)/i);
  if (uidMatch) data.universityId = uidMatch[1];

  for (const img of getDescendants(mainDoc, (el) => getTagName(el) === 'img')) {
    const src = getAttr(img, 'src');
    if (src) {
      const lowerSrc = src.toLowerCase();
      if (
        lowerSrc.endsWith('.js') ||
        lowerSrc.includes('logo') ||
        lowerSrc.includes('captcha')
      )
        continue;

      const uid = (data.universityId as string) || '';
      if (
        lowerSrc.includes('studentphotos') ||
        lowerSrc.includes('profile') ||
        (uid && src.includes(uid))
      ) {
        data.photoUrl = src;
      }
    }
  }
  if (!data.photoUrl) {
    const imgMatch = mainHtml.match(
      /<img[^>]*src=["']([^"']*(?:studentphotos|profile|uploads|data:\s*image)[^"']*)["']/i
    );
    if (imgMatch && !imgMatch[1].toLowerCase().endsWith('.js')) {
      let photoSrc = imgMatch[1];
      if (photoSrc.replace(/\s/g, '').toLowerCase().startsWith('data:image')) {
        photoSrc = photoSrc.replace(/\s/g, '');
      }
      data.photoUrl = photoSrc;
    }
  }

  const extendedDetails: Record<string, unknown> = {};
  const isHeading = (el: HtmlElement): boolean => {
    const tag = getTagName(el);
    return (
      tag === 'h1' ||
      tag === 'h2' ||
      tag === 'h3' ||
      tag === 'h4' ||
      tag === 'h5' ||
      tag === 'h6' ||
      tag === 'legend' ||
      hasClass(el, 'panel-heading')
    );
  };

  pages.forEach((page, pageIdx) => {
    const doc = parseHtml(page.html);
    const tables = getDescendants(doc, (el) => getTagName(el) === 'table');

    tables.forEach((table, tableIdx) => {
      const rows = getDescendants(table, (el) => getTagName(el) === 'tr');
      if (rows.length < 2) return;

      let maxCells = 0;
      let headerRowIdx = 0;
      let potentialHeaders: string[] = [];

      rows.slice(0, 3).forEach((row, idx) => {
        const cells = getDescendants(row, (el) => {
          const tag = getTagName(el);
          return tag === 'th' || tag === 'td';
        });
        if (cells.length > maxCells) {
          maxCells = cells.length;
          headerRowIdx = idx;
          potentialHeaders = cells.map((el) =>
            getText(el)
              .trim()
              .replace(/[\r\n]+/g, ' ')
          );
        }
      });

      let hasColons = false;
      for (let i = 0; i < potentialHeaders.length; i += 2) {
        if (
          potentialHeaders[i].includes(':') ||
          (i + 1 < potentialHeaders.length &&
            potentialHeaders[i + 1].includes(':'))
        ) {
          hasColons = true;
        }
      }

      let tableName =
        page.name && page.name !== 'Unknown Tab'
          ? page.name
          : `table${pageIdx}_${tableIdx + 1}`;
      const prevHeadingEl = findPrevSibling(table, isHeading);
      const prevHeading = prevHeadingEl ? getText(prevHeadingEl).trim() : '';
      const tableParent = getParent(table);
      const parentHeadingEl = tableParent
        ? findPrevSibling(tableParent, isHeading)
        : null;
      const parentHeading = parentHeadingEl
        ? getText(parentHeadingEl).trim()
        : '';

      let tabLinkName = '';
      const tabPane = findClosest(table, (el) => {
        if (hasClass(el, 'tab-pane')) return true;
        const id = getAttr(el, 'id');
        return Boolean(id && (id.startsWith('tab') || id.startsWith('yt')));
      });
      const tabPaneId = tabPane ? getAttr(tabPane, 'id') : undefined;
      if (tabPaneId) {
        const targetHref = `#${tabPaneId}`;
        const matchingLinks = getDescendants(
          mainDoc,
          (el) => getTagName(el) === 'a' && getAttr(el, 'href') === targetHref
        );
        tabLinkName = matchingLinks
          .map((el) => getText(el))
          .join('')
          .trim();
      }

      if (tabLinkName) {
        tableName = tabLinkName;
      } else if (
        prevHeading &&
        prevHeading.length > 2 &&
        prevHeading.length < 50
      ) {
        tableName = prevHeading;
      } else if (
        parentHeading &&
        parentHeading.length > 2 &&
        parentHeading.length < 50
      ) {
        tableName = parentHeading;
      } else if (tableIdx > 0 && page.name && page.name !== 'Unknown Tab') {
        tableName = `${page.name} ${tableIdx + 1}`;
      }

      const cleanKey = tableName.replace(/[^a-zA-Z0-9\s]/g, '');
      const finalKey = cleanKey || `section${pageIdx}_${tableIdx + 1}`;

      if (!hasColons) {
        const headers = potentialHeaders;
        if (headers.filter((h: string) => h).length > 0) {
          const tableData: unknown[] = [];
          rows.slice(headerRowIdx + 1).forEach((row) => {
            const cells = getDescendants(
              row,
              (el) => getTagName(el) === 'td'
            ).map((el) => {
              const link = findFirst(el, (node) => getTagName(node) === 'a');
              const rawHref = link ? getAttr(link, 'href') : undefined;
              if (link && rawHref) {
                let href = rawHref;
                if (href.startsWith('/') && !href.startsWith('//')) {
                  href = new URL(href, ERP_URL).href;
                }
                return {
                  type: 'link',
                  text: getText(el).trim() || 'Link',
                  url: href,
                };
              }
              return getText(el).trim();
            });
            if (cells.length > 0) {
              const rowObj: Record<string, unknown> = {};
              headers.forEach((h: string, idx: number) => {
                if (h) rowObj[h] = cells[idx] || '';
              });
              if (Object.values(rowObj).some((v: unknown) => v !== '')) {
                tableData.push(rowObj);
              }
            }
          });

          if (tableData.length > 0) {
            extendedDetails[finalKey] = tableData;
          }
        }
      } else {
        if (pageIdx === 0) {
          const cells = getDescendants(table, (el) => getTagName(el) === 'td');
          for (let i = 0; i < cells.length; i += 2) {
            if (i + 1 < cells.length) {
              let label = getText(cells[i]).trim();
              const value = getText(cells[i + 1])
                .trim()
                .replace(/^:\s*/, '')
                .trim();
              label = label.replace(/^:\s*/, '').replace(/:$/, '').trim();
              if (label && label.length > 1 && value && value !== ':') {
                if (!extendedDetails[label]) {
                  extendedDetails[label] = value;
                }
                const lKey = label.toLowerCase();
                if (lKey.includes('admission date')) data.admissionDate = value;
                if (lKey.includes('date of birth') || lKey === 'dob')
                  data.dob = value;
                if (lKey.includes('blood group')) data.bloodGroup = value;
                if (lKey.includes('email')) data.email = value;
                if (lKey.includes('height')) data.height = value;
                if (lKey.includes('weight')) data.weight = value;
                if (lKey.includes('regulation')) data.regulation = value;
                if (lKey.includes('program')) data.program = value;
              }
            }
          }
        }
      }
    });
  });

  data.extendedProfile = JSON.stringify(extendedDetails);
  return data;
}
