import test from 'node:test'
import assert from 'node:assert/strict'
import { isVisualAnswer, isPendingImage, galleryItems, answerLayout } from '../public/answer-layout.js'

test('图片进回答区', () => {
  assert.equal(isVisualAnswer({ kind: 'image', url: '/media/x.png' }), true)
})

test('视频只有 ready 才进回答区', () => {
  assert.equal(isVisualAnswer({ kind: 'video', status: 'pending' }), false)
  assert.equal(isVisualAnswer({ kind: 'video', status: 'failed' }), false)
  assert.equal(isVisualAnswer({ kind: 'video', status: 'ready', url: '/media/x.mp4' }), true)
})

test('音乐有播放器，占用回答区', () => {
  assert.equal(isVisualAnswer({ kind: 'music', track: { title: '小星星' } }), true)
})

test('没有媒体时是普通布局', () => {
  assert.equal(isVisualAnswer(null), false)
  assert.equal(isVisualAnswer(undefined), false)
})

test('正在画的占位认得出来，也不进相册', () => {
  const pending = { kind: 'image', status: 'pending', caption: '奇奇正在画…' }
  assert.equal(isPendingImage(pending), true)
  assert.equal(isPendingImage({ kind: 'image', status: 'ready', url: '/media/a.png' }), false)
  assert.equal(galleryItems([pending]).length, 0)
})

test('一次画三张，相册里三张都在（原来只剩最后一张）', () => {
  const media = [
    { kind: 'image', url: '/media/a.png', caption: '小猫' },
    { kind: 'image', url: '/media/b.png', caption: '小狗' },
    { kind: 'image', url: '/media/c.png', caption: '小兔' },
  ]
  const items = galleryItems(media)
  assert.deepEqual(items.map((item) => item.url), ['/media/a.png', '/media/b.png', '/media/c.png'])
})

test('相册跳过音乐、生成中的视频和没地址的图', () => {
  const media = [
    { kind: 'music', track: { title: '小星星' } },
    { kind: 'video', status: 'pending', taskId: 't1' },
    { kind: 'image', url: '' },
    { kind: 'video', status: 'ready', url: '/media/v.mp4' },
    { kind: 'image', status: 'pending', caption: '正在画' },
  ]
  assert.deepEqual(galleryItems(media).map((item) => item.kind + ':' + (item.url || '')), ['video:/media/v.mp4'])
})

test('只有音乐时切回答区，相册为空，播放器有数据', () => {
  const layout = answerLayout([{ kind: 'music', track: { title: '小星星', url: '/x' } }])
  assert.equal(layout.layout, 'visual')
  assert.deepEqual(layout.items, [])
  assert.equal(layout.pending, null)
  assert.equal(layout.player.track.title, '小星星')
})

test('生成中也要占回答区，出图后换成真图', () => {
  const pending = answerLayout([{ kind: 'image', status: 'pending', caption: '奇奇正在画…' }])
  assert.equal(pending.layout, 'visual')
  assert.equal(pending.pending.caption, '奇奇正在画…')
  assert.deepEqual(pending.items, [])

  const done = answerLayout([{ kind: 'image', status: 'ready', url: '/media/a.png' }])
  assert.equal(done.layout, 'visual')
  assert.equal(done.pending, null)
  assert.equal(done.items.length, 1)
})

test('没有当前媒体（null / 非数组）不炸', () => {
  assert.equal(answerLayout(null).layout, '')
  assert.equal(answerLayout(undefined).layout, '')
  assert.deepEqual(answerLayout('oops').items, [])
})
