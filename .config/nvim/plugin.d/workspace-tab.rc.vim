" タブごとの workspace (作業ディレクトリ)。
"
" workspace はタブローカルの cwd (:tcd) そのもの。fern・ddu・:terminal など
" cwd を起点に動くものは、何もしなくてもそのタブの workspace に追従する。
" :tabnew は直前のタブの :tcd を引き継ぐので、新しいタブは TabNewEntered で
" Neovim 全体の cwd に戻し、workspace を選ぶ前の状態から始める。
"
" 選ぶ一覧は <Leader>gw (ddu の workspace source。ghq のリポジトリと
" g:workspace_extra_repos を並べ、展開すると worktree が子として出る)。
"   <CR>         ddu を開いたタブの cwd を変える
"   <Leader>tt   新しいタブを開いてそこの cwd にする
"   <Leader>te   新しいタブを開いてそこの cwd にし、:terminal を始める

" ghq の外にあるリポジトリで、一覧に並べたいもの。
let g:workspace_extra_repos = get(g:, 'workspace_extra_repos', ['~/dotfiles'])

" ターミナル以外のタブのラベル先頭に出すブランチ名の印の色 (base.vim の GetTabLabel)。
highlight default WorktreeTabLabel guifg=#1c1c1c guibg=#ffaf00 gui=bold ctermfg=black ctermbg=214
" 非アクティブなタブ向けの控えめな配色。常時表示されるバッジなので、
" アクティブなタブだけ目立つ色にし、それ以外はタブラインの地色に近い
" 落ち着いた色にしてタブライン全体がうるさくならないようにする。
highlight default WorktreeTabLabelInactive guifg=#a8a8a8 guibg=#3a3a3a gui=NONE ctermfg=248 ctermbg=238

" ddu の workspace source (denops/@ddu-sources/workspace.ts) を読み込ませる。
let &runtimepath .= ',' . expand('~/dotfiles/.config/nvim/workspace')

augroup WorkspaceTab
  autocmd!
  autocmd TabNewEntered * if haslocaldir(-1, 0) | execute 'cd' fnameescape(getcwd(-1, -1)) | endif
  autocmd TermOpen * call s:RememberTermDir()
augroup END

" workspace source の action から呼ばれる。mode は 'current' (ddu を開いたタブ)、
" 'tab' (新しいタブ)、'terminal' (新しいタブで :terminal)。新しいタブを開くのは
" ddu の UI が閉じた後にする (action の最中に開くと、UI を閉じる処理が元のタブへ
" フォーカスを戻してしまう)。
function! WorkspaceOpen(path, mode) abort
  let path = fnamemodify(a:path, ':p')
  if !isdirectory(path)
    echoerr 'Not a directory: ' . path
    return
  endif
  if a:mode ==# 'current'
    execute 'tcd' fnameescape(path)
    return
  endif
  call timer_start(0, {-> s:OpenInNewTab(path, a:mode ==# 'terminal')})
endfunction

function! s:OpenInNewTab(path, terminal) abort
  tabnew
  execute 'tcd' fnameescape(a:path)
  if a:terminal
    terminal
  endif
endfunction

function! WorkspaceStart() abort
  call ddu#start(#{
        \ name: 'workspace',
        \ sources: [#{
        \   name: 'workspace',
        \   params: #{ extraRepos: map(copy(g:workspace_extra_repos), {_, p -> fnamemodify(expand(p), ':p:h')}) },
        \ }],
        \ sourceOptions: #{ workspace: #{ defaultAction: 'workspace' } },
        \ uiParams: #{ ff: #{ displayTree: v:true, startAutoAction: v:false } },
        \ })
endfunction

nnoremap <silent> <Leader>gw <Cmd>call WorkspaceStart()<CR>

" シェルが始まったディレクトリと、その元のリポジトリ名を覚えておく。ラベルは
" ここから作るので、シェルの中で cd しても変わらない。TermOpen の時点の
" getcwd() は、:terminal を実行したウィンドウ (:tcd したタブならその cwd)。
function! s:RememberTermDir() abort
  let dir = getcwd()
  let b:workspace_term_dir = dir
  let common = trim(system('git -C ' . shellescape(dir) . ' rev-parse --path-format=absolute --git-common-dir 2>/dev/null'))
  " 元のリポジトリの .git の親ディレクトリ名。worktree でも元のリポジトリ名になる。
  let b:workspace_term_repo = v:shell_error == 0 ? fnamemodify(substitute(common, '/\.git/\?$', '', ''), ':t') : ''
endfunction

" ターミナルのタブのラベル。「元のリポジトリ名-ブランチ名」、detached HEAD なら
" 元のリポジトリ名だけ、git 管理外ならディレクトリ名だけ。
function! WorkspaceTermLabel(bufnr) abort
  let dir = getbufvar(a:bufnr, 'workspace_term_dir', '')
  let repo = getbufvar(a:bufnr, 'workspace_term_repo', '')
  if dir ==# ''
    return 'terminal'
  endif
  if repo ==# ''
    return fnamemodify(dir, ':t')
  endif
  " CachedGitBranchAt() は base.vim で定義 (タブ/lualine のブランチ表示で共通利用)。
  let branch = CachedGitBranchAt(dir)
  return branch ==# '' || branch ==# 'HEAD' ? repo : repo . '-' . branch
endfunction
