import shared from "../../js/notion-content-shared.js";

export function readShortSiteName(siteName) {
  return shared.getSitePresentation({ siteName }).shortName;
}
