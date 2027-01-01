// Shared by path-based collections and the current batch in Quick Search.
// Keep the suffixes local to the filename so a dotted parent cannot affect it.
const suffixes = {
  document: 'pdf doc docx docm dotx dotm odt ott rtf txt md markdown pages tex wps org rst xls xlsx xlsm xltx xltm csv tsv numbers ods ots et ppt pptx pptm potx potm ppsx ppsm key odp otp dps epub mobi azw azw3 djvu fb2 cbz cbr',
  image: 'jpg jpeg png heic heif gif webp tiff tif bmp raw cr2 cr3 nef arw dng orf raf svg avif ico jxl',
  audio: 'mp3 flac wav aac m4a aiff aif ogg opus wma alac ape dsf mid midi m4b oga',
  video: 'mp4 mov mkv avi m4v webm wmv flv mpg mpeg 3gp rmvb vob m2ts mts ogv',
  archive: 'zip rar 7z tar gz tgz bz2 xz dmg iso zst lz lzma tbz2 txz jar',
  code: 'js jsx mjs cjs ts tsx mts cts vue svelte html htm xhtml css scss sass less py pyw ipynb rs c h cc cpp cxx hpp m mm swift go java kt kts scala rb php cs fs dart lua r jl pl sh bash zsh fish ps1 bat sql json jsonc xml yaml yml toml graphql gradle zig ex exs erl hs sol',
  design: 'psd ai sketch fig xd indd afdesign afphoto procreate blend c4d',
}
const types = new Map(Object.entries(suffixes).flatMap(([type, list]) =>
  list.split(' ').map(ext => [ext, type])))

export const fileTypes = [...Object.keys(suffixes), 'other']

export function fileType(path, extension) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (['makefile', 'dockerfile', 'cmakelists.txt'].includes(name)) return 'code'
  const ext = extension?.replace(/^\./, '').toLowerCase()
  if (ext) return types.get(ext) ?? 'other'
  const dot = name.lastIndexOf('.')
  return dot > 0 ? types.get(name.slice(dot + 1)) ?? 'other' : 'other'
}
