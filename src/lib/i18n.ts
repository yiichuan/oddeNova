export function isZh(): boolean {
  try { return navigator.language.startsWith('zh'); } catch { return false; }
}

export const zh: boolean = isZh();

/**
 * The Favorites page's empty line, 中文, named rather than inlined below.
 *
 * It is set in 京華老宋体, the same face the studio's opening line uses, and that
 * face ships as a subset of exactly the characters it has to draw — so the
 * build needs to read this string as text, not as a lookup.
 * See scripts/build-greeting-font-subset.ts.
 */
export const FAVORITES_EMPTY_ZH = '收藏的对话会在这里显示';

/**
 * The theme song's opening line, 中文, named for the same reason as the one
 * above: it lands in the greeting slot, in 京華老宋体, so the subset build has
 * to be able to read it as text rather than as a lookup.
 *
 * Short on purpose. That slot holds one centred line in the middle of an empty
 * conversation — the pool in `greetings.ts` is the register it has to sit in,
 * and a paragraph there reads as a notice rather than an opening.
 */
export const THEME_SONG_INTRO_ZH = '听听看 《奥德诺娃的梦呓》，接收 创作 的 邀约';

/**
 * The opening line of a session started from a featured piece, 中文, named for
 * the same reason as the two above: it lands in the greeting slot — the draft
 * in `featured-session.ts` flags it `isGreeting` — so the subset build has to
 * be able to read it as text rather than as a lookup.
 *
 * Only the template's own characters need covering. What the three
 * placeholders carry is a piece's title, its original artist and whoever coded
 * it, and those are Latin, drawn by EB Garamond ahead of this face (see
 * --font-jinghua-laosongti). A featured piece with a Chinese title would need
 * its characters added here.
 */
export const FEATURED_OPENED_INTRO_ZH =
  '{coder} 用 Strudel 写的《{title}》（原作 {originalArtist}），已在工作室中。';

/**
 * The opening line of the first-run guide's practice session, 中文, named for
 * the same reason as the three above: the practice session's first message is
 * flagged `isGreeting` (see `onboarding/practice-session.ts`), so it lands in
 * the greeting slot, in 京華老宋体, and the subset build has to read it as text.
 * "oddeNova" is Latin and drawn by EB Garamond ahead of this face.
 */
export const ONBOARDING_PRACTICE_INTRO_ZH = '这是 oddeNova 的默认印象曲，也是你的练习作品。跟着指引，先听一听，再试着改变它。';

const S: Record<string, readonly [string, string]> = {
  // Common
  cancel:       ['取消', 'Cancel'],
  close:        ['关闭', 'Close'],
  save:         ['保存', 'Save'],
  send:         ['发送', 'Send'],
  stop:         ['停止', 'Stop'],
  pause:        ['暂停', 'Pause'],
  delete:       ['删除', 'Delete'],
  edit:         ['编辑', 'Edit'],
  copy:         ['复制', 'Copy'],
  retry:        ['重试', 'Retry'],
  loading:      ['加载中…', 'Loading…'],
  noMoreSessions: ['没有更多会话', 'No more sessions'],
  sessionListNetworkError: ['会话列表加载失败，请重试', 'Could not load sessions. Please try again'],
  sessionDetailNetworkError: ['会话详情加载失败，请重试', 'Could not load the session. Please try again'],
  loadMoreFailed: ['加载更多失败，请重试', 'Could not load more. Please try again'],
  play:         ['播放', 'Play'],
  playStarting: ['正在加载声音…', 'Loading sounds…'],
  updatePattern: ['更新', 'Update'],
  playbackProgress: ['播放进度', 'Playback progress'],
  volume:       ['音量', 'Volume'],
  mute:         ['静音', 'Mute'],
  unmute:       ['取消静音', 'Unmute'],
  collapseViz:  ['收起动画', 'Collapse visuals'],
  expandViz:    ['展开动画', 'Expand visuals'],

  // Primary navigation
  primaryNavigation: ['一级菜单', 'Primary navigation'],
  navHome:       ['工作室', 'Studio'],
  navFeatured:   ['精选', 'Featured'],
  navFavorites:  ['收藏', 'Favorites'],
  navAudition:   ['试听', 'Sounds'],
  navMore:       ['更多', 'More'],
  navLearnStrudel: ['学习 Strudel', 'Learn Strudel'],
  navSettings:   ['设置', 'Settings'],
  navAccount:    ['账号', 'Account'],
  expandNavigation:   ['展开导航栏', 'Expand navigation'],
  collapseNavigation: ['收起导航栏', 'Collapse navigation'],
  expandNavPages:     ['展开页面菜单', 'Show pages'],
  collapseNavPages:   ['收起页面菜单', 'Hide pages'],

  // Audition (试听)
  auditionSearchResults: ['搜索结果', 'Results'],
  auditionSearch:      ['搜索采样名称', 'Search sounds'],
  auditionClearSearch: ['清除搜索', 'Clear search'],
  auditionCategories:  ['采样分类', 'Sound categories'],
  auditionNoResults:   ['没有匹配的采样', 'No sounds match'],
  auditionLastHeard:   ['刚刚试听', 'Last heard'],
  auditionCopyCode:    ['复制代码', 'Copy code'],
  auditionCopied:      ['已复制', 'Copied'],
  auditionUnavailable: ['这个采样没有加载', "This sound isn't loaded"],
  auditionPlayFailed:  ['播放失败，再点一次试试', "Couldn't play it. Press again to retry"],

  // Featured
  featuredList:       ['精选作品', 'Featured pieces'],
  featuredIntroLabel:  ['内容来源说明', 'About these albums'],
  featuredIntro:       ['精选内容收集于互联网，仅作演示与学习之用，版权归原作者所有。',
                        'The featured pieces are collected from the internet, shown here for demonstration and study only; all rights belong to their original creators.'],
  featuredCodedBy:     ['代码', 'Code'],
  featuredNothingPlaying: ['未在播放', 'Nothing playing'],
  featuredPlayPiece:   ['播放这首', 'Play this piece'],
  featuredPrevPiece:   ['上一首', 'Previous piece'],
  featuredNextPiece:   ['下一首', 'Next piece'],
  featuredSourcePost:  ['原帖', 'Original post'],
  featuredSourceRepo:  ['源码仓库', 'Source repo'],
  featuredSourcePattern: ['Strudel 源码', 'Strudel source'],
  featuredSourceCollection: ['收录仓库', 'Collection repo'],
  featuredNowPlaying:  ['播放中', 'Now playing'],
  featuredEnableTilt:  ['开启倾斜效果', 'Enable tilt'],
  openInStudio:        ['在工作室打开', 'Open in Studio'],
  featuredBack:        ['返回', 'Back'],
  featuredCode:        ['代码', 'Code'],
  featuredNotes:       ['介绍', 'About'],
  featuredStyle:       ['风格', 'Style'],
  featuredTempo:       ['速度', 'Tempo'],
  featuredLayers:      ['音层', 'Layers'],
  featuredOpenDetail:  ['查看详情', 'View details'],
  featuredAlbumTracks: ['《{album}》的曲目', '{album} tracks'],
  featuredAlbumOf:     ['专辑《{album}》', 'Album {album}'],
  featuredOpenedIntro: [FEATURED_OPENED_INTRO_ZH,
                        '{coder}’s Strudel rendition of “{title}” (originally by {originalArtist}), now in the studio.'],

  // Favorites
  favoritesList:        ['收藏的对话', 'Favorited conversations'],
  favoritesConversation:['对话', 'Conversation'],
  favoritesCodeTitle:   ['代码', 'Script'],
  /* The script a conversation was left at when no reply committed it — the
     model's `kind: 'final'`. Named for where it sits and not for what it is:
     it is the newest of the scripts and outside the V01/V02 sequence, which
     is all a reader needs, and calling it final would say the piece was
     settled when all that happened is that nothing came after it. */
  favoritesLatestScript:['最新', 'Latest'],
  favoritesSavedAt:     ['收藏于 {time}', 'Saved {time}'],
  favoritesTurnCount:   ['{n} 条消息', '{n} messages'],
  favoritesCodeCount:   ['{n} 段代码', '{n} scripts'],
  favoritesJumpToCode:  ['查看第 {n} 版代码', 'Show take {n}'],
  favoritesReasoningTitle: ['构思过程', 'Ideation process'],
  favoritesEmptyTitle:  [FAVORITES_EMPTY_ZH, 'Conversations you keep will show up here'],
  favoritesYou:         ['我', 'You'],
  favoritesTurnRail:    ['我说过的话', 'What you asked for'],
  favoritesJumpToTurn:  ['跳到这句：{text}', 'Jump to: {text}'],
  favoritesSearch:      ['搜索收藏', 'Search favorites'],
  favoritesSearchHint:  ['搜索', 'Search'],
  favoritesSearchClear: ['清除搜索', 'Clear search'],
  favoritesSearchEmpty: ['没有匹配的收藏', 'Nothing matches'],

  // Keeping one, letting one go
  favorite:             ['收藏', 'Add to favorites'],
  unfavorite:           ['取消收藏', 'Remove from favorites'],
  deleteFavorite:       ['永久删除', 'Delete for good'],
  favoriteDoneTitle:    ['已收藏', 'Kept'],
  unfavoriteDoneTitle:  ['已取消收藏', 'Let go'],
  favoriteDeletedTitle: ['已删除', 'Deleted'],
  favoriteActionView:   ['查看', 'View'],
  favoriteActionUndo:   ['撤销', 'Undo'],
  favoriteActionFailed: ['收藏操作失败，请重试。', 'Favorite action failed. Please try again.'],
  /* Asked before the act rather than reported after it, which is what a phone
     has to do: there is no room down there for a strip offering an undo, and a
     thumb resting at the foot of a reading is exactly where these two keys
     are. Each says what happens, not "are you sure". */
  unfavoriteAsk:        ['不再收藏这段对话？它会回到会话列表里。', 'Let this conversation go? It returns to your sessions.'],
  /* The way out of every question that would take a conversation away — this
     page's two, and the history list's bin. Not 「取消」, which beside
     「取消收藏」 is the same two characters meaning the opposite thing — one is
     the way out of the question, the other is the answer to it. Both options
     are verbs on the conversation instead: keep it as it is, or do the thing
     that was asked. */
  keepIt:               ['保留', 'Keep it'],
  deleteFavoriteAsk:    ['永久删除这段对话？删除后无法恢复。', 'Delete this conversation for good? It cannot be brought back.'],

  // Account
  account:      ['账号', 'Account'],
  email:        ['邮箱', 'Email'],
  password:     ['密码', 'Password'],
  confirmPassword: ['确认密码', 'Confirm password'],
  showPassword: ['显示密码', 'Show password'],
  hidePassword: ['隐藏密码', 'Hide password'],

  // First-entry welcome
  welcomeTitle:             ['即刻开始，Vibe 一支属于你自己的 BGM', 'Start now — vibe a BGM all your own'],
  welcomeOr:                ['或者', 'or'],
  welcomeContinueWithEmail: ['使用邮箱继续', 'Continue with email'],
  welcomeCreateAccount:     ['创建账户', 'Create account'],
  welcomeHaveAccount:       ['已经有账户？', 'Already have an account?'],
  welcomeNoAccount:         ['还没有账户？', 'No account yet?'],
  welcomeSignUpLink:        ['注册', 'Sign up'],

  // App status
  engineStarting:   ['音频引擎启动中，请稍后再试', 'Audio engine starting, please try again later'],
  preparingToPlay:  ['准备播放…', 'Preparing to play…'],
  interrupted:      ['已中断', 'Interrupted'],
  agentTurnRecovered: ['上次处理已中断，你可以重试。', 'The last turn was interrupted. You can retry it.'],
  agentTurnBusyInAnotherTab: ['这个会话正在处理另一条消息，请等它完成。', 'This session is already processing a message. Wait for it to finish.'],
  agentTurnChangedInAnotherTab: ['会话已在另一个标签页更新，请刷新页面后重新发送。', 'This session changed in another tab. Refresh before sending.'],
  agentRouterNoChange: ['本轮没有产生新的作品改动。', 'This turn produced no changes to the composition.'],
  agentRouterExecutionFailed: ['本轮未能完成改动，已保留当前版本。', 'The edit could not be completed. Your current version is preserved.'],
  agentRouterScopeConflict: ['改动超出本轮授权范围，已保留当前版本。', 'The edit exceeded the authorized scope. Your current version is preserved.'],
  agentRouterCreated: ['已保存新作品。', 'New composition saved.'],
  agentRouterTempoSaved: ['已保存速度改动。', 'Tempo change saved.'],
  agentRouterLayersSaved: ['已保存声部改动。', 'Layer changes saved.'],
  agentRouterAddedLayers: ['已保存新增声部。', 'New layers saved.'],
  agentRouterRemovedLayers: ['已删除指定声部并保存。', 'Selected layers removed and saved.'],
  agentRouterSectionSaved: ['已保存指定段落的改动。', 'Changes to the selected section saved.'],
  agentRouterParameterSaved: ['已保存指定参数的改动。', 'Changes to the selected parameter saved.'],
  agentRevisionSaved: ['已保存音乐修改', 'Music revision saved'],
  agentRevisionStale: ['作品在处理期间已更新，请基于当前版本重试。', 'The composition changed during this turn. Retry from the current version.'],
  agentRevisionPlaybackFailed: ['修改已保存，播放失败。', 'Changes saved. Playback failed.'],
  agentNoCode:      ['agent 没有产出代码', 'Agent produced no code'],
  agentResponseFailed: ['网络发生错误，请重试', 'A network error occurred. Please retry'],
  requestFailed:    ['请求失败', 'Request failed'],
  loadingShare:     ['正在载入分享内容…', 'Loading shared content…'],
  shareLoadFailed:  ['分享内容加载失败', 'Failed to load shared content'],
  importSucceeded:  ['导入成功', 'Imported successfully'],
  importUpdated:    ['已更新', 'Updated'],
  importBranched:   ['当前版本已保留，新导入的更新已创建为新分支', 'The current version was preserved and the imported update was created as a new branch'],
  importUnsupported:['导入链接版本不受支持，请更新 oddeNova 或 oddenova-strudel skill', 'This import link version is unsupported. Update oddeNova or the oddenova-strudel skill'],
  importInvalid:    ['导入链接无效', 'Invalid import link'],
  importMemoryWarning: ['当前无法持久保存，刷新后可能丢失', 'Persistent storage is unavailable; this import may be lost after refresh'],
  /* The mobile top bar's right-hand door. Named for what it opens onto rather
     than for the gesture, so the label reads the same whether the window is
     currently up or not — the way back out is the backdrop. */
  expandCode:       ['代码展开', 'Code'],
  newSession:       ['新建会话', 'New session'],
  sessionHistory:   ['会话历史', 'Session history'],
  navSearch:        ['搜索', 'Search'],
  newSessionTitle:  ['新会话', 'New session'],
  themeSongTitle:   ['oddeNova beta 1.0 默认印象', 'oddeNova beta 1.0 Default Impression'],
  themeSongIntro:   [THEME_SONG_INTRO_ZH,
                     'Hear “Reverie of oddeNova” — and take up the invitation to write.'],
  branchSuffix:     ['（分支）', ' (branch)'],
  sessionSyncOffline: ['未同步到云端 · 联网后自动上传', 'Not synced to cloud · uploads when online'],
  sessionSyncRetrying:['同步失败，正在重试', 'Sync failed; retrying'],

  // Tool call labels (formatToolCall)
  arrangeMusic:   ['正在编排…', 'Arranging…'],
  readScore:      ['读取当前曲谱', 'Read current score'],
  validateCode:   ['校验代码', 'Validate code'],
  commitAndPlay:  ['提交并播放', 'Commit and play'],
  searchingSamples: ['正在搜索采样…', 'Searching samples…'],
  runningTool: ['正在处理…', 'Working…'],

  // TopActionBar
  settings:        ['设置', 'Settings'],
  share:           ['分享', 'Share'],
  sharing:         ['分享中…', 'Sharing…'],
  shareFailed:     ['分享失败', 'Share failed'],
  shareFailedRetry:['分享失败，请重试', 'Share failed, please retry'],
  shareDetailsCopied: ['分享信息已复制', 'Share details copied'],
  shared:          ['已分享', 'Shared'],
  sharedMusicCreation: ['分享了一段音乐创作', 'Shared a music creation'],
  export:          ['导出', 'Export'],
  download:        ['下载', 'Download'],
  exportAudio:     ['导出音频', 'Export audio'],
  audioFormat:     ['音频格式', 'Audio format'],
  learn:           ['学习', 'Learn'],
  openMenu:        ['打开菜单', 'Open menu'],
  menu:            ['菜单', 'Menu'],
  rendering:       ['渲染中…', 'Rendering…'],
  exportFailed:    ['导出失败', 'Export failed'],
  filename:        ['文件名', 'Filename'],
  generateSongTitle:       ['自动生成曲名', 'Generate song title'],
  generatingSongTitle:     ['曲名生成中…', 'Generating song title…'],
  generateSongTitleFailed: ['曲名生成失败，请手动输入', 'Could not generate song title. You can enter one manually.'],
  startCycle:      ['起始 cycle', 'Start cycle'],
  endCycle:        ['结束 cycle', 'End cycle'],
  estDuration:     ['预计时长', 'Est. duration'],
  cycleError:      ['起始 cycle 必须小于结束 cycle', 'Start cycle must be less than end cycle'],
  sampleRate:      ['采样率', 'Sample rate'],
  setUpLater:      ['稍后设置', 'Set up later'],

  // Account
  accountDesc:          ['登录后即可收藏对话，创作也会同步到你的账号。', 'Sign in to keep conversations — your work syncs to your account.'],
  accountActionFailed:  ['操作失败，请稍后重试。', 'Action failed. Please try again later.'],
  supabaseNotConfigured:['Supabase 尚未配置，当前只能以游客模式使用。', 'Supabase is not configured. Guest mode is still available.'],
  signIn:               ['登录', 'Sign in'],
  continueWithGoogle:   ['使用 Google 继续', 'Continue with Google'],
  orUseEmail:           ['或使用邮箱', 'or use email'],
  signOut:              ['退出登录', 'Sign out'],
  signedInAs:           ['当前登录', 'Signed in as'],
  createAccount:        ['注册账号', 'Create account'],
  needAccount:          ['注册账号', 'Create account'],
  haveAccount:          ['已有账号，去登录', 'Already have an account'],
  forgotPassword:       ['忘记密码？', 'Forgot password?'],
  backToSignIn:         ['返回登录', 'Back to sign in'],
  sendResetEmail:       ['发送重置邮件', 'Send reset email'],
  newPassword:          ['新密码', 'New password'],
  confirmNewPassword:   ['确认新密码', 'Confirm new password'],
  updatePassword:       ['更新密码', 'Update password'],
  passwordsDoNotMatch:  ['两次输入的密码不一致', 'Passwords do not match'],
  confirmEmailSent:     ['确认邮件已发送。请先完成邮箱确认。', 'Confirmation email sent. Confirm your email.'],
  passwordResetSent:    ['密码重置邮件已发送。', 'Password reset email sent.'],
  authErrorInvalidCredentials:['邮箱或密码不正确，请检查后重试。', 'Incorrect email or password. Please check and try again.'],
  authErrorEmailNotConfirmed:['请先完成邮箱验证，再登录。', 'Please verify your email before signing in.'],
  authErrorUserAlreadyExists:['该邮箱已注册，请直接登录或重置密码。', 'An account with this email already exists. Sign in or reset your password.'],
  authErrorWeakPassword:['密码至少需要 8 个字符。', 'Your password must be at least 8 characters.'],
  authErrorInvalidEmail:['邮箱格式不正确，请检查后重试。', 'Enter a valid email address and try again.'],
  authErrorRateLimited:['操作过于频繁，请稍后再试。', 'Too many attempts. Please wait a moment and try again.'],
  authErrorSignupDisabled:['当前暂不支持注册新账号。', 'New account registration is currently unavailable.'],
  authErrorSamePassword:['新密码不能与当前密码相同。', 'Your new password must be different from your current password.'],
  authErrorSessionExpired:['登录状态已失效，请重新登录后再试。', 'Your session has expired. Please sign in and try again.'],
  authErrorNetwork:['网络连接失败，请检查网络后重试。', 'Unable to connect. Check your network and try again.'],
  authErrorGoogleCancelled:['已取消 Google 登录。', 'Google sign-in was cancelled.'],
  authErrorGoogleFailed:['Google 登录失败，请重试。', 'Google sign-in failed. Please try again.'],
  authErrorGoogleIdentityConflict:[
    '该邮箱已有账号，请先使用邮箱密码登录后再重试。',
    'An account already uses this email. Sign in with email and password, then try again.',
  ],
  syncingLocalHistory:  ['正在同步本机历史', 'Syncing local history'],
  syncingLocalHistoryDesc:['正在将本机游客模式下的对话记录导入当前账号并同步到云端，请稍候。', 'Importing local guest conversations into this account and syncing them to the cloud. Please wait.'],
  syncLocalHistoryFailed:['本机历史同步失败', 'Local history sync failed'],
  syncLocalHistoryOffline:['当前网络不可用，这些对话已保存在本机，联网后会自动继续同步。',
                           "You're offline right now. These conversations are saved on this device and will keep syncing automatically once you're back online."],
  syncLocalHistoryRejected:['部分对话未能同步到云端，已留在本机，下次登录会继续尝试。',
                            'Some conversations could not be synced to the cloud. They remain on this device, and importing will resume the next time you sign in.'],
  syncLocalHistoryLater:['稍后再说', 'Later'],

  // Privacy policy
  privacyPolicy:       ['隐私政策', 'Privacy Policy'],
  opensInNewTab:       ['（在新标签页中打开）', '(opens in a new tab)'],

  // ChatInput
  addImage:            ['添加图片', 'Add image'],
  imageAttachment:     ['图片', 'Image'],
  addImageHint:        ['添加图片', 'Add image'],
  removeImage:         ['移除', 'Remove'],
  processingImages:    ['正在处理图片…', 'Processing images…'],
  inputPlaceholder:    ['输入文字描述音乐...', 'Describe your music...'],
  choiceInputPlaceholder: ['或输入你的想法', 'Or write your own idea…'],
  chatSendInProgress: ['已有消息正在发送，请稍后再试。', 'A message is already being sent. Please try again shortly.'],
  choiceOptionsLabel: ['选择创作方向并发送', 'Choose and send a creative direction'],
  hummingStart: ['开始哼唱录音', 'Record a hummed melody'],
  hummingStop: ['停止录音', 'Stop recording'],
  hummingRecording: ['哼唱录音', 'Humming recording'],
  hummingDefaultInstruction: ['写出这段旋律', 'Write out this melody'],
  hummingUnderstand: ['理解', 'Understand'],
  hummingUnderstandingUpload: ['点击「理解」会将录音上传给千问', 'Understand sends the recording to Qwen'],
  hummingUnderstandingPending: ['千问正在分析录音…', 'Qwen is analyzing the recording…'],
  hummingUnderstandingResult: ['千问音乐分析', 'Qwen music analysis'],
  hummingUnderstandingMelodyStyle: ['旋律风格', 'Melody style'],
  hummingAnalysisPitch: ['音高', 'Pitch'],
  hummingAnalysisNoteCount: ['音符数', 'Note count'],
  hummingAnalysisBpm: ['速度', 'BPM'],
  hummingAnalysisTimeSignature: ['拍号', 'Time signature'],
  hummingAnalysisMelodyStart: ['旋律起始', 'Melody start'],
  hummingAnalysisMelodyEnd: ['旋律终止', 'Melody end'],
  hummingAnalysisMelodyDuration: ['旋律时长', 'Melody duration'],
  hummingAnalysisRecordingDuration: ['录音时长', 'Recording duration'],
  hummingAnalysisNoteDuration: ['时长', 'Duration'],
  hummingAnalysisRest: ['音前间隔', 'Gap before note'],
  hummingAnalysisLevel: ['相对电平', 'Relative level'],
  hummingAnalysisContour: ['音高轮廓', 'Pitch contour'],
  hummingAnalysisUncertain: ['音高不确定', 'Pitch uncertain'],
  hummingAnalysisLowSignal: ['录音信号偏弱', 'Weak recording signal'],
  hummingAnalysisAmbiguous: ['部分旋律存在歧义', 'Some notes are ambiguous'],
  hummingAnalysisBeatDuration: ['每拍时长', 'Beat duration'],
  hummingAnalysisPulseAnchor: ['节拍参考点', 'Pulse anchor'],
  hummingAnalysisOnsetFit: ['起音匹配率', 'Onset alignment'],
  hummingAnalysisAlternativeBpm: ['备选速度', 'Alternative BPM'],
  hummingAnalysisDownbeat: ['首个可识别重拍', 'First supported downbeat'],
  hummingAnalysisMeterBasis: ['拍号依据', 'Meter basis'],
  hummingAnalysisRepeatedAccents: ['节拍中的重复重音', 'Repeated accents on the estimated pulse'],
  hummingAnalysisUnavailable: ['未识别', 'Undetermined'],
  hummingAnalysisSource: ['解析来源', 'Analysis source'],
  hummingUnderstandingSignIn: ['请登录后使用千问分析。', 'Sign in to analyze the recording with Qwen.'],
  hummingUnderstandingUnavailable: ['千问分析服务暂未配置。', 'Qwen analysis is not configured yet.'],
  hummingUnderstandingProviderUrl: ['无法调用百炼接口，请检查千问分析的服务地址及模型可用性。', 'Check the Qwen service address and model availability.'],
  hummingUnderstandingProviderAuth: ['百炼鉴权失败，请检查密钥地域和模型权限。', 'Qwen authentication failed. Check the key region and model permissions.'],
  hummingUnderstandingProviderInput: ['百炼未接受本次分析请求，录音已保留。', 'Qwen rejected this analysis request. Your recording is still available.'],
  hummingUnderstandingInvalidResult: ['千问返回的分析结果不完整，请重试。', 'Qwen returned an incomplete analysis. Try again.'],
  hummingUnderstandingSessionCheck: ['暂时无法验证登录状态，请稍后重试。', 'Your sign-in could not be verified. Try again shortly.'],
  hummingUnderstandingInvalidAudio: ['无法上传这段录音，请试试重新录制。', 'This recording could not be uploaded. Try recording again.'],
  hummingUnderstandingRateLimited: ['千问请求过多，请稍后重试。', 'Too many requests. Try again shortly.'],
  hummingUnderstandingTimeout: ['千问分析超时，请重试。', 'Qwen analysis timed out. Try again.'],
  hummingUnderstandingFailed: ['千问分析失败，请重试。', 'Qwen analysis failed. Try again.'],
  hummingStyleAnalysisFailed: ['哼唱听感未知', 'Humming style unknown'],
  hummingDownloadMidi: ['下载 MIDI', 'Download MIDI'],
  hummingDownloadMidiFailed: ['MIDI 导出失败，请重试。', 'Could not export MIDI. Try again.'],
  hummingNoteStart: ['起点', 'Start'],
  hummingNoteEnd: ['终点', 'End'],
  hummingOriginal: ['原始哼唱', 'Original humming'],
  hummingPlaybackProgress: ['录音播放进度', 'Recording playback position'],
  hummingPlaybackError: ['暂时无法播放这段录音', 'This recording could not be played'],
  hummingRetryPlayback: ['重试播放', 'Reload and play'],
  hummingStarting: ['正在开启麦克风…', 'Opening microphone…'],
  hummingRecordingNow: ['正在录音', 'Recording'],
  hummingFinalizing: ['正在准备录音…', 'Preparing recording…'],
  hummingCloudAnalysisHint: ['解析或发送时，音高与音量数据会交给对话 Agent 判断音符。', 'Analyzing or sending shares pitch and loudness measurements with the chat agent.'],
  hummingReadingWaveform: ['正在识别旋律的音高和节奏…', 'Identifying the melody’s pitches and rhythm…'],
  hummingAnalysisSummary: ['哼唱分析结果', 'Humming analysis'],
  hummingWaveformReadComplete: ['已识别音高、音符长短和停顿', 'Identified pitches, note lengths, and pauses'],
  hummingTranscribing: ['正在收听并分析…', 'Listening and analyzing…'],
  hummingCancelRecognition: ['取消识别', 'Cancel recognition'],
  hummingCancelRecording: ['取消录音', 'Discard recording'],
  hummingRerecord: ['重录', 'Record again'],
  hummingCancelRerecord: ['取消重录', 'Cancel re-recording'],
  hummingRerecordStarting: ['正在开启麦克风…', 'Opening microphone…'],
  hummingRerecordingNow: ['正在重新录音', 'Re-recording'],
  hummingRerecordFinalizing: ['正在准备新录音…', 'Preparing new recording…'],
  hummingRerecordFailed: ['重录失败，原录音已保留。', 'Re-recording failed. The original recording is still available.'],
  hummingReplacementCandidate: ['新录音（尚未保存）', 'New recording (not saved yet)'],
  hummingSavingReplacement: ['正在保存新录音…', 'Saving new recording…'],
  hummingReplacementStorageUnavailable: ['新录音尚未保存，原录音已保留。请重试保存，或使用原录音。', 'The new recording is not saved. The original is still available. Retry saving or use the original.'],
  hummingRetrySaveReplacement: ['重试保存新录音', 'Retry saving new recording'],
  hummingUseOriginalRecording: ['使用原录音', 'Use original recording'],
  hummingDelete: ['删除录音', 'Delete recording'],
  hummingPreview: ['试听哼唱录音', 'Preview humming recording'],
  hummingAudioUnavailable: ['这台设备上已找不到原始录音；识别出的旋律仍可用于 AI 对话。', 'The original recording is no longer on this device. The detected melody is still available to the AI conversation.'],
  hummingStorageUnavailable: ['录音无法持久保存。请重试保存，或删除录音后只发送文字。', 'The recording could not be saved. Retry saving or delete it to send text only.'],
  hummingRetrySave: ['重试保存', 'Retry saving'],
  hummingMicUnavailable: ['此浏览器无法使用麦克风录音。', 'Microphone recording is unavailable in this browser.'],
  hummingMicDenied: ['麦克风权限未开启。允许麦克风后再试一次。', 'Microphone access was denied. Allow microphone access and try again.'],
  hummingMicFailed: ['录音中断了，请重录。', 'Recording stopped unexpectedly. Please record again.'],
  hummingNoMelody: ['没有识别到清晰旋律，请保留录音并重试，或换设备。', 'No clear melody was detected. Keep the recording and retry, or use another device.'],
  hummingTimeout: ['旋律识别超时，录音已保留，可以重试。', 'Melody transcription timed out. Your recording is available to retry.'],
  hummingFailed: ['哼唱识别失败，录音已保留，可以重试。', 'Humming transcription failed. Your recording is available to retry.'],
  tabToFill:           ['按 Tab 键填入', 'Press Tab to fill'],
  notInitialized:      ['未初始化', 'Not initialized'],
  restartEngine:       ['重启引擎', 'Restart engine'],
  engineInitializing:  ['初始化中...', 'Initializing...'],
  engineFailed:        ['初始化失败', 'Engine init failed'],
  engineFailedRetry:   ['初始化失败，请点击重试按钮', 'Engine init failed — click retry'],

  // ApiKeyModal
  setApiKey:    ['设置 API Key', 'Set API Key'],
  apiKeyDesc:   ['选择服务商并填入对应的 API Key，即可开始使用。Key 仅保存在本地浏览器中。', 'Select a provider and enter the API Key to get started. Keys are stored locally in your browser.'],
  currentUsing:  ['当前使用', 'Currently using'],
  provider:      ['服务商', 'Provider'],
  model:         ['模型', 'Model'],
  officialLabel: ['官方体验', 'Official Trial'],
  qrAlt:        ['扫码加入 oddeNova 用户群，免费领取体验 API Key', 'Scan to join the oddeNova community and get a free API Key'],
  scanToJoin:   ['扫码入群', 'Scan to join'],
  freeApiKey:   ['免费领体验 API Key', 'Get a free trial API Key'],

  // Model settings workspace
  modelProviders: ['模型服务商', 'Model providers'],
  chooseProvider: ['选择模型', 'Choose a model'],
  currentlyActive: ['正在使用', 'Active'],
  providerPickerHint: ['完成配置并保存设置后，oddeNova 将开始使用所选模型。', 'After you finish configuring and save, oddeNova will start using the selected model.'],
  officialProviderDescription: ['由 oddeNova 官方服务提供模型能力，无需配置个人 API Key。', 'Model access is provided by oddeNova. No personal API Key is required.'],
  thirdPartyProviderDescription: ['使用您自己的模型服务商凭证连接模型，保存后生效。API Key 只会保存在当前浏览器中。', 'Connect with your own model provider credentials. Changes take effect after saving. Your API Key is stored only in this browser.'],
  modelConfiguration: ['模型配置', 'Model configuration'],
  modelVersion: ['模型版本', 'Model version'],
  modelVersionHint: ['选择用于生成和修改音乐的模型。', 'Choose the model used to generate and revise music.'],
  managed: ['托管', 'Managed'],
  officialKeyHint: ['官方服务的访问凭证由平台安全托管。', 'Credentials for the official service are managed by the platform.'],
  apiKeyLocalHint: ['Key 仅保存在当前浏览器中。', 'The key is stored only in this browser.'],
  noApiKeyRequired: ['无需配置 API Key', 'No API Key required'],
  hideApiKey: ['隐藏 API Key', 'Hide API Key'],
  showApiKey: ['显示 API Key', 'Show API Key'],
  apiKeyRequired: ['请输入该服务商的 API Key。', 'Enter an API Key for this provider.'],
  settingsSaved: ['设置已保存', 'Settings saved'],
  settingsSaveFailed: ['保存失败，请重试。', 'Could not save settings. Try again.'],
  saveSettings: ['保存设置', 'Save settings'],

  // Settings sections
  settingsSections: ['设置分区', 'Settings sections'],
  settingsModel: ['模型', 'Model'],
  settingsAppearance: ['外观', 'Appearance'],
  modelSettingsDescription: ['选择用于生成和修改音乐的模型服务商，并配置对应的访问凭证。', 'Choose the provider that generates and revises your music, then configure its credentials.'],
  appearanceDescription: ['调整 oddeNova 的配色与工作室动画。', 'Adjust how oddeNova looks and which animation the studio plays.'],

  // Appearance — theme
  theme: ['主题', 'Theme'],
  themeHint: ['选择界面的配色方案。', 'Choose the color scheme for the interface.'],
  themeSystem: ['跟随系统', 'Match system'],
  themeDark: ['深色', 'Dark'],
  themeLight: ['浅色', 'Light'],
  switchToLight: ['切换到浅色', 'Switch to light'],
  switchToDark: ['切换到深色', 'Switch to dark'],
  comingSoon: ['即将推出', 'Coming soon'],
  lightThemeUnavailable: ['浅色主题仍在制作中，目前所有选项都以深色显示。', 'The light theme is still in the works — every option renders dark for now.'],

  // Appearance — animation
  animation: ['动画', 'Animation'],
  animationHint: ['选择工作室动画面板播放的动画。', 'Choose the animation that plays in the studio visual pane.'],
  animationGalaxy: ['Galaxy', 'Galaxy'],
  animationGalaxyHint: ['三维旋臂星系，镜头随音乐游移。', 'A 3D spiral galaxy with a camera that drifts with the music.'],
  animationGalaxyAscii: ['Galaxy ASCII', 'Galaxy ASCII'],
  animationGalaxyAsciiHint: ['由字符网格绘制的二维星系。', 'A 2D galaxy drawn as a grid of characters.'],
  animationVisual: ['动画面板', 'Animation visual'],
  studioAnimationVisible: ['在工作室中显示动画', 'Show the animation in the studio'],
  studioAnimationVisibleHint: [
    '关闭后，工作室不再显示代码面板下方的动画窗口。',
    'Turn this off and the studio drops the animation pane below the code panel.',
  ],
  studioAnimationOff: ['动画关闭', 'Animation off'],

  // PersonaModal
  customPersonas:     ['自定义人物', 'Custom personas'],
  noCustomPersonas:   ['还没有自定义人物', 'No custom personas yet'],
  newPersona:         ['新建自定义人物', 'New custom persona'],
  editPersona:        ['编辑人物', 'Edit persona'],
  personaName:        ['名字', 'Name'],
  personaPrompt:      ['人设', 'Persona'],
  personaPromptPlaceholder: ['描述一下这个人物的性格和说话方式，比如它是谁、会怎么和你聊天。', "Describe this persona's character and how they talk — for example, who they are and how they'd chat with you."],

  // ConversationView
  strudelCode:   ['Strudel 代码', 'Strudel code'],
  lines:         ['行', 'lines'],
  branchFrom:    ['创建分支对话', 'Create branch conversation'],
  thinking:      ['思考中...', 'Thinking...'],
  routerStageRouting: ['正在理解…', 'Figuring out what you need…'],
  routerStageImage: ['查看图片中…', 'Looking at the image…'],
  routerStageHumming: ['收听哼唱中…', 'Listening to the humming…'],
  routerStageAnalysis: ['正在分析…', 'Analyzing…'],
  routerStageComposition: ['正在编排…', 'Arranging…'],
  routerStageStructure: ['正在构思…', 'Planning the structure…'],
  routerStageValidation: ['正在检查编曲…', 'Checking the arrangement…'],
  routerStageRepair: ['正在修复代码…', 'Fixing the code…'],
  routerStageReply: ['正在回复…', 'Writing a reply…'],
  routerArrangement: ['编排', 'Arrangement'],
  routerCompletion: ['完成', 'Completion'],
  reasoningTitle:['构思', 'Ideation'],
  collapseReasoning: ['收起推理过程', 'Collapse reasoning'],
  expandReasoning:   ['展开推理过程', 'Expand reasoning'],
  jumpToLatest:      ['回到最新', 'Jump to latest'],
  actionsTitle:  ['行动过程', 'Process'],
  rollbackHere:  ['回滚到此处', 'Roll back to here'],
  showMore:      ['显示更多', 'Show more'],
  showLess:      ['显示更少', 'Show less'],
  copyCode:      ['复制代码', 'Copy code'],
  viewChanges:   ['查看修改', 'View changes'],
  yourEdits:     ['你的修改', 'Your edits'],
  viewingVersion:['正在查看这一轮的版本 · 只读', 'Viewing this take · read-only'],
  backToMyEdits: ['返回我的修改', 'Back to my edits'],
  codeViewToggle: ['代码写法', 'Code view'],
  readingStrudelDocs: ['查阅 Strudel 语法', 'Checking the Strudel reference'],
  codeViewTracks: ['轨道', 'Tracks'],
  codeViewSections: ['段落', 'Sections'],
  codeViewSectionsLabel: ['按段落写的代码（只读）', 'Code by section (read-only)'],
  noCodeChanges: ['本轮代码没有变化', 'No code changes in this turn'],
  revisionPlaybackFailed: ['代码已更新 · 播放失败', 'Code updated · playback failed'],
  unchangedLines: ['{count} 行未变化', '{count} unchanged lines'],

  // HistoryPanel
  history:    ['历史对话', 'History'],
  noSessions: ['暂无会话', 'No sessions'],
  historySearch:      ['搜索历史对话', 'Search history'],
  historySearchHint:  ['搜索', 'Search'],
  historySearchClear: ['清除搜索', 'Clear search'],
  historySearchEmpty: ['没有匹配的对话', 'No matching conversations'],
  /* What the pencil does, said in a word rather than drawn. The mark in the
     row can be a pencil because it stands on the row it renames; a line in a
     menu has to name the thing it acts on. */
  rename:             ['重命名', 'Rename'],
  /* The bin in the list asks this first. A session deleted here is gone from
     this device and from the account, and 「保留」 is the other answer. */
  deleteSessionAsk:   ['删除这段对话？删除后无法恢复。', 'Delete this conversation? It cannot be brought back.'],

  // Sidebar
  choosePersona: ['选择人物', 'Choose persona'],
  replaySession: ['回放会话', 'Replay session'],
  viewHistory:   ['查看历史', 'View history'],
  playSong:      ['来首适合演示场合的曲子', 'A song for a presentation'],
  moodTooltip:   ['根据你最近的活动感知心情生成音乐', 'Generate music based on your recent mood and activity'],
  moodGenerate:  ['根据心情生成音乐', 'Mood-based music'],

  // Voice input
  startVoiceInput:   ['语音输入', 'Voice input'],
  voiceMicPermissionDenied: ['无法访问麦克风，请允许此网站使用麦克风', 'Microphone access was denied. Allow microphone access for this site.'],
  voiceMicNotFound: ['未找到可用的麦克风', 'No microphone was found'],
  voiceRecordingFailed: ['录音失败，请重试', 'Recording failed. Please try again.'],
  voiceEmptyRecording: ['没有录到音频，请重试', 'No audio was captured. Please try again.'],
  voiceTranscriptionFailed: ['转写失败', 'Transcription failed'],

  // strudel / engine
  clickToResume:   ['点击播放继续', 'Click to resume'],
  emptyCode:       ['代码为空', 'Code is empty'],
  copyShareLink:   ['复制分享链接', 'Copy share link'],

  // LearnPage
  learnPageTitle:    ['Strudel 文档', 'Strudel Docs'],
  backToApp:         ['返回 oddeNova', 'Back to oddeNova'],
  tableOfContents:   ['目录', 'Contents'],
  prevChapter:       ['上一篇', 'Previous'],
  nextChapter:       ['下一篇', 'Next'],
  viewOriginal:      ['查看英文原文', 'View English original'],
  translatedOn:      ['翻译于', 'Translated'],
  notTranslatedNotice: [
    '这部分内容目前只有英文版。以下链接会跳转到 strudel.cc 的原文页面。',
    "This section hasn't been translated into Chinese yet — the content below links to the original page on strudel.cc.",
  ],
  openOriginalPage:  ['打开原文页面 ↗', 'Open original page ↗'],
  // Thinking level
  thinkingLevel:        ['思考强度', 'Thinking level'],
  thinkingLevelLow:     ['轻', 'Low'],
  thinkingLevelMedium:  ['中', 'Medium'],
  thinkingLevelHigh:    ['高', 'High'],
  // First-run guide (src/onboarding/)
  navOnboarding:              ['新手指引', 'Getting started'],
  onboardingPracticeTitle:    ['我的第一次创作', 'My first creation'],
  onboardingPracticeIntro:    [ONBOARDING_PRACTICE_INTRO_ZH, "This is oddeNova's Default Impression, and it's your practice piece. Follow the guide: listen first, then try changing it."],
  onboardingInviteTitle:      ['oddeNova：欢迎！', 'oddeNova: Welcome!'],
  onboardingInviteBody:       ['用 6 个步骤，体验如何通过和 oddeNova 对话来创作乐曲。', 'In six steps, see how you can make music by talking with oddeNova.'],
  onboardingStart:            ['开始', 'Start'],
  onboardingLater:            ['稍后再说', 'Later'],
  onboardingResumeTitle:      ['继续上次练习', 'Pick up your practice'],
  onboardingResumeBody:       ['你的指引练习还没完成，可以从刚才的步骤接着来。', "Your guided practice isn't finished yet. You can pick up from the step you were on."],
  onboardingResume:           ['继续', 'Continue'],
  onboardingRestart:          ['重新开始', 'Start over'],
  onboardingCannotResume:     ['练习作品已被删除或修改，无法接着演示。可以重新建立一份练习，你现有的内容不会被覆盖。', "The practice piece was deleted or changed, so the guide can't pick up from there. You can start a fresh practice; nothing you already have will be overwritten."],
  onboardingSkip:             ['跳过', 'Skip'],
  onboardingExitHintTitle:    ['之后想继续？', 'Want to continue later?'],
  onboardingExitHintDesktopBody: ['在左侧导航打开「更多」，选择「新手指引」即可重新开始。', 'Open More in the left navigation, then choose Getting started to begin again.'],
  onboardingExitHintMobileBody: ['打开左上角菜单，在「更多」里可以重新找到「新手指引」。', 'Open the menu in the top left, then find Getting started under More.'],
  onboardingExitHintDismiss:  ['知道了', 'Got it'],
  onboardingExitHintMenu:     ['菜单', 'Menu'],
  onboardingPrev:             ['上一步', 'Back'],
  onboardingNext:             ['下一步', 'Next'],
  onboardingRetry:            ['重试', 'Try again'],
  onboardingListenOriginalTitle: ['先听一听原曲', 'Listen to the original'],
  onboardingListenOriginalBody:  ['点击 {play}，听开头 5 秒，留意铺开的背景和弦。5 秒后会自动暂停，你也可以随时自己暂停。', 'Press {play} and listen to the first 5 seconds, noticing the wide background chords. It pauses by itself at 5 seconds, and you can pause any time.'],
  onboardingPreparingSounds:  ['正在准备音色…', 'Loading sounds…'],
  onboardingListenHeard:      ['听完了，点击「下一步」继续。', 'Heard it — press Next to continue.'],
  onboardingSoundsFailed:     ['音色没能加载，请检查网络后重试。', "Couldn't load the sounds. Check your connection and try again."],
  onboardingSendTitle:        ['告诉 oddeNova 你想要的变化', 'Tell oddeNova what to change'],
  onboardingSendBody:         ['示例要求已经填进输入框，点击 {send} 发送。', 'An example request is already in the message box. Press {send} to send.'],
  onboardingLoadingPreset:    ['正在载入示例改编…', 'Loading the example edit…'],
  onboardingDeliveryFailed:   ['示例没能保存，请再点一次发送。', "The example couldn't be saved. Press send again."],
  onboardingReplyTitle:       ['看看 oddeNova 改了什么', 'See what oddeNova changed'],
  onboardingReplyBody:        ['它保留了原来的背景和弦，只在开头 10 秒新增了一段「开场电钢琴」。回复下方的代码对比，就是这次新增的部分。', 'It kept the background chords and added an "opening electric piano" to just the first 10 seconds. The code comparison under the reply is the part it added.'],
  onboardingListenAdaptedTitle: ['再听改编后的版本', 'Now listen to the new version'],
  onboardingListenAdaptedBody:  ['再次点击 {play}，听开头 5 秒。背景和弦还在，留意新版多出来的一颗颗琴音。', 'Press {play} again and listen to the first 5 seconds. The background chords are still there. Listen for the single piano notes the new version adds.'],
  onboardingChangeTitle:      ['新增的音层在这里', "Here's the added layer"],
  onboardingChangeBody:       ['高亮的这段就是新增的「开场电钢琴」（horizon_intro），只在开头 10 秒弹奏；原来的背景和声 horizon 保持原样。不需要读懂代码，下次用一句话描述想要的变化就行。', 'The highlighted part is the added "opening electric piano" (horizon_intro). It plays only in the first 10 seconds, and the original background harmony, horizon, is unchanged. You don\'t need to read the code; next time just describe the change you want in a sentence.'],
  onboardingDoneTitle:        ['你已经完成第一次改编', "You've made your first change"],
  onboardingDoneBody:         ['先说出想法，再听听变化，就能一步步做出自己的乐曲。', 'Say what you want, listen to what changed, and build your own piece one step at a time.'],
  onboardingDoneSaved:        ['练习作品已保留在历史中。', 'Your practice piece is saved in your history.'],
  onboardingDoneUnsaved:      ['你可以继续改这首。', 'You can keep working on this piece.'],
  onboardingCompareOriginal:  ['原版', 'Original'],
  onboardingCompareAdapted:   ['改编', 'New'],
  onboardingKeepEditing:      ['继续改这首', 'Keep working on this'],
  onboardingCreateNew:        ['创作一首新的', 'Start a new piece'],
  // The phone's four-stage reading of the same guide (MobileOnboardingTour)
  onboardingMobileInviteBody:    ['用 7 个步骤，体验如何通过和 oddeNova 对话来创作乐曲。', 'In seven steps, see how you can make music by talking with oddeNova.'],
  onboardingMobileOpenWindow:    ['点击打开代码窗口，代码和播放都在这里。', 'Tap to open the code window. The code and playback are both here.'],
  onboardingMobilePlayOriginal:  ['点击播放，听开头 5 秒，留意铺开的背景和弦。', 'Tap play and listen to the first 5 seconds. Notice the wide background chords.'],
  onboardingMobileSoundHint:     ['播放前，请确认手机没有静音、音量已调高。', "Before you play, make sure your phone isn't muted and the volume is up."],
  onboardingMobileCloseWindow:  ['听过原版了，点击关闭代码窗口，试着改一改。', "You've heard the original. Tap to close the code window and try changing it."],
  onboardingMobileOriginalHeard: ['原版已经听过了，接着试试改一改。', "You've heard the original. Next, try changing it."],
  onboardingMobileContinueSend:  ['继续发送想法', 'Continue'],
  onboardingMobileSend:          ['要求已经填好，点击发送试试看。', 'The request is filled in. Tap send to try it.'],
  onboardingMobileExit:          ['退出指引', 'Exit guide'],
  onboardingMobileReadReply:     ['背景和弦保留了，开头多了一串琴音。', 'The background chords stayed, and a run of piano notes now opens the piece.'],
  onboardingMobileHearChange:    ['听听改编', 'Hear the change'],
  // The desktop guide: four turns of a first creation (FirstCreationTour)
  firstCreationInviteBody:       ['用 4 个步骤，体验如何通过和 oddeNova 对话，从零写出一首曲子。', 'In four steps, see how talking with oddeNova takes you from nothing to a finished piece.'],
  firstCreationCompose1Title:    ['说出你想要的音乐', 'Say what you want to hear'],
  firstCreationCompose1Body:     ['点击 {send} 发送，oddeNova 会写出第一段音乐。', 'Press {send} and oddeNova will write your first music.'],
  firstCreationCompose2Title:    ['接着往上加', 'Add to it'],
  firstCreationCompose2Body:     ['再说一句，加上钢琴。点击 {send} 发送。', 'One more sentence: add piano. Press {send} to send it.'],
  firstCreationCompose3Title:    ['再添一点氛围', 'Add some atmosphere'],
  firstCreationCompose3Body:     ['点击 {send} 发送。', 'Press {send} to send it.'],
  firstCreationCompose4Title:    ['写成一整首', 'Make it a whole piece'],
  firstCreationCompose4Body:     ['最后，来完成扩写。点击 {send} 发送。', 'Finally, extend it into a full piece. Press {send} to send it.'],
  firstCreationDeliveryFailed:   ['这一步没能完成，请再点一次发送。', "This step didn't finish. Press send again."],
  firstCreationExplain1Title:    ['这是它写出的代码', 'This is the code it wrote'],
  firstCreationExplain1Body:     ['你的一句话变成了这段正在播放的代码。每个 @layer 是一个音层：底鼓、军鼓、踩镲叠在一起。不需要读懂代码，接着用一句话说想法就行。', 'Your one sentence became this code, playing now. Each @layer is one layer: kick, snare and hats stacked together. You don\'t need to read it; just say what you want next.'],
  firstCreationExplain2Title:    ['新增了钢琴旋律', 'A piano melody was added'],
  firstCreationExplain2Body:     ['框出来的这段就是新加的钢琴声部，原来的三层鼓组一行没动。', 'The framed part is the new piano layer. The three drum layers above it are untouched.'],
  firstCreationExplain3Title:    ['又多了两层背景', 'Two background layers joined'],
  firstCreationExplain3Body:     ['框出来的是新增的和声垫和黑胶底噪，铺在鼓和钢琴下面；钢琴也多了一点延迟。', 'Framed are the new pad and vinyl crackle, laid under the drums and piano. The piano also gained a little delay.'],
  firstCreationDoneTitle:        ['你已经完成第一次创作', "You've made your first piece"],
  // The close's body: the emphasised part first, then the rest of the sentence.
  firstCreationDoneNoCode:       ['不需要看懂代码', "You don't need to read the code"],
  firstCreationDoneBody:         ['，只要说出想法、听听变化，就能一步步做出自己的乐曲。', ': say what you want, listen to what changed, and build your piece one step at a time.'],
  // …and on a phone (MobileFirstCreationTour)
  firstCreationMobileInviteBody: ['用 5 个步骤，体验如何通过和 oddeNova 对话，从零写出一首曲子。', 'In five steps, see how talking with oddeNova takes you from nothing to a finished piece.'],
  firstCreationMobileCompose1:   ['点击发送，oddeNova 会写出第一段音乐。', 'Tap send and oddeNova will write your first music.'],
  firstCreationMobileCompose2:   ['接着往上加钢琴，点击发送。', 'Now add piano on top. Tap send.'],
  firstCreationMobileCompose3:   ['再添加一点氛围。', 'Add a little more atmosphere.'],
  firstCreationMobileCompose4:   ['最后，来完成扩写。', 'Finally, extend it into a full piece.'],
  firstCreationMobileOpenCode:   ['音乐背后是什么？点击右上角的代码按钮看看。', "What's behind the music? Tap the code key at the top right."],
  firstCreationMobileReadCode:   ['你说的每一句话都变成了这段代码，正是这些代码在驱动音乐的播放。不需要读懂它，想改哪里，回到对话里说一句就行。', "Everything you said became this code, and it's this code that drives the music you hear. You don't need to read it; to change anything, just say so in the conversation."],
  firstCreationGotIt:            ['知道了', 'Got it'],
  onboardingMobileListenAdapted: ['点回复下方的播放，听 0～5 秒里多出来的琴音。', 'Tap play under the reply and listen for the new piano notes in the first 5 seconds.'],
  onboardingMobileHeardContinue: ['听到了，继续', 'Heard it, continue'],
  onboardingMobileFinishBody:    ['原来的背景还在，多了一串开场琴音。下次也可以这样描述你想要的变化。', 'The original background is still there, with a new opening run of piano. Next time, describe the change you want the same way.'],
  onboardingMobileViewChange:    ['查看修改部分', 'View what changed'],
  onboardingMobileHideChange:    ['收起修改', 'Hide the change'],
  onboardingMobileChangeNote:    ['新增的是 horizon_intro；原背景和声 horizon 保持原样。', 'The new layer is horizon_intro. The original background harmony, horizon, is unchanged.'],
  onboardingMobileTargetLost:    ['没找到要指向的位置。', "Couldn't find what to point at."],
  onboardingMobileRelocate:      ['重新定位', 'Find it again'],
  // FeatureLoadBoundary (src/components/async/): lazy page/modal shell states.
  featureLoading:       ['加载中…', 'Loading…'],
  featureLoadFailed:    ['这一内容未能加载。', "Couldn't load this."],
  featureLoadRetry:     ['重新加载', 'Try again'],
};

export function t(key: string): string {
  const entry = S[key];
  if (!entry) return key;
  return zh ? entry[0] : entry[1];
}
