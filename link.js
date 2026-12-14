const isWebUrl = (text) => URL.canParse(text) && ['http:', 'https:'].includes(new URL(text).protocol);

function linkLabels(url) {
  const { hostname, pathname } = new URL(url);
  const repoItem = pathname.match(/([^/]+)\/(?:-\/)?(?:pull|issues|merge_requests)\/(\d+)/);
  if (repoItem) {
    const [, repo, number] = repoItem;
    return { name: `${repo}#${number}`, tag: repo, repo };
  }
  const issueKey = pathname.match(/\b([A-Z][A-Z0-9]+)-\d+\b/);
  if (issueKey) return { name: issueKey[0], tag: issueKey[1] };
  const lastSegment = pathname.split('/').filter(Boolean).at(-1);
  return { name: lastSegment ? `${hostname}/${lastSegment}` : hostname };
}

module.exports = { isWebUrl, linkLabels };
