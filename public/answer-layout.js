// 判断这条媒体要不要占用"回答区"（右侧大面板）。
// 图片总是要；视频只有真的生成好了（ready）才进面板，
// 生成中/失败仍然用小卡片，别让一块空地占着舞台。
export function isVisualAnswer(media) {
  if (!media) return false
  if (media.kind === 'image') return true
  if (media.kind === 'video') return media.status === 'ready'
  return false
}

// 奇奇还在画、图还没回来的占位。
export function isPendingImage(media) {
  return Boolean(media) && media.kind === 'image' && media.status === 'pending'
}

// 回答区里真正能看的东西：画好的图 + 生成完的视频。
// 一次回答画了两三张时全部收进来，不再只剩最后一张。
export function galleryItems(media) {
  const list = Array.isArray(media) ? media : []
  return list.filter((item) => {
    if (!item) return false
    if (item.kind === 'image') return !isPendingImage(item) && Boolean(item.url)
    if (item.kind === 'video') return item.status === 'ready' && Boolean(item.url)
    return false
  })
}

// 舞台排版决策：要不要切回答区、相册里放什么、有没有生成中的占位。
// 只回答"长什么样"，不碰 DOM。
export function answerLayout(media) {
  const list = Array.isArray(media) ? media : []
  const items = galleryItems(list)
  const pending = list.find(isPendingImage) || null
  return {
    layout: items.length || pending ? 'visual' : '',
    items,
    pending,
  }
}
