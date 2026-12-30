import { $, el } from './ui.js'
export function previewImage(value) {
  if (
    typeof value !== 'string' ||
    value.length > 250000 ||
    !/^data:image\/(png|webp|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(value)
  )
    return null
  const img = el('img', 'projectImage')
  img.alt = ''
  img.src = value
  return img
}
export function projectSettings(meta, modal) {
  const initial = String(meta.get('name'))
  let image = meta.get('image'),
    changed = false
  modal(
    'Project settings',
    '<label>Project name<input aria-label="Name" required maxlength="48"></label><div class="projectPicture"><div id="picturePreview"></div><div><button type="button" id="pickPicture">Choose image…</button><button type="button" id="removePicture" class="danger">Remove image</button></div></div><input hidden type="file" id="projectPicture" accept="image/png,image/jpeg,image/webp,image/gif"><p>Everyone in the project sees this image. We use a square crop from the centre.</p>',
    'Save',
    (name) => {
      if (!name) throw Error('Enter a project name.')
      meta.doc.transact(() => {
        if (name !== initial) meta.set('name', name)
        if (changed) image ? meta.set('image', image) : meta.delete('image')
      })
    },
  )
  const input = $('#fields input')
  input.value = initial
  input.select()
  const file = $('#projectPicture'),
    submit = $('#actions .primary')
  function render() {
    $('#picturePreview').replaceChildren(
      previewImage(image) || el('span', '', input.value.trim().slice(0, 2).toUpperCase()),
    )
    $('#removePicture').hidden = !image
  }
  render()
  input.oninput = render
  $('#removePicture').onclick = () => {
    image = null
    changed = true
    render()
  }
  $('#pickPicture').onclick = () => file.click()
  file.onchange = async () => {
    const blob = file.files[0]
    file.value = ''
    if (!blob) return
    $('#error').textContent = ''
    if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type) || blob.size > 12000000) {
      $('#error').textContent = 'Choose a PNG, JPG, WebP or GIF under 12 MB.'
      return
    }
    const pick = $('#pickPicture'),
      remove = $('#removePicture')
    pick.disabled = remove.disabled = submit.disabled = true
    let bitmap
    try {
      bitmap = await createImageBitmap(blob)
      if (!file.isConnected) return
      const side = Math.min(bitmap.width, bitmap.height)
      const canvas = el('canvas')
      canvas.width = canvas.height = 192
      const context = canvas.getContext('2d')
      context.imageSmoothingQuality = 'high'
      context.drawImage(
        bitmap,
        (bitmap.width - side) / 2,
        (bitmap.height - side) / 2,
        side,
        side,
        0,
        0,
        192,
        192,
      )
      image = canvas.toDataURL('image/png')
      changed = true
      render()
    } catch {
      if (file.isConnected) $('#error').textContent = 'Could not open this image.'
    } finally {
      bitmap?.close()
      pick.disabled = remove.disabled = submit.disabled = false
    }
  }
}
