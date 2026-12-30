import { conversation } from './messages.js'
import { $, el, button, icons, toast } from './ui.js'

export function friends({ api, modal, project, open, canSwitch, browse, folderField, onChange }) {
  const entry = $('#accountEntry')
  let me,
    contacts = []
  const seenKey = (peer) => 'seen:' + me + ':' + peer
  const unread = (f) => f.latest > Number(localStorage.getItem(seenKey(f.id)) || 0)
  function badges() {
    $('#friends').classList.toggle(
      'unread',
      contacts.some((f) => unread(f) || (!f.accepted && f.sender !== me)),
    )
  }
  function sync(data) {
    const id = data?.user?.id
    const next = data?.friends || []
    if (id === me && JSON.stringify(contacts) === JSON.stringify(next)) return
    me = id
    contacts = next
    badges()
    onChange()
  }
  function message(f) {
    conversation({
      friend: f,
      me,
      modal,
      call,
      seen: (id) => {
        if (id > Number(localStorage.getItem(seenKey(f.id)) || 0)) {
          localStorage.setItem(seenKey(f.id), String(id))
          badges()
          onChange()
        }
      },
    })
  }
  function updateEntry(signedIn, name) {
    entry.textContent = signedIn ? 'Account' : 'Sign in'
    entry.title = signedIn
      ? name
        ? 'Signed in as ' + name
        : 'Your account'
      : 'Sign in to CollabCode'
    entry.classList.toggle('signedIn', signedIn)
  }
  const call = async (op, values = {}) => {
    try {
      const data = await api('account', { op, ...values })
      if (data.restoreError) {
        entry.textContent = 'Retry sign-in'
        entry.title = 'Check your saved session'
        entry.classList.remove('signedIn')
      } else if ('configured' in data) updateEntry(data.signedIn ?? !!data.user, data.user?.name)
      if (data.user || ('configured' in data && !data.signedIn && !data.restoreError)) sync(data)
      if (data.warning) toast(data.warning)
      return data
    } catch (err) {
      if (err.message === 'Please sign in again.') {
        updateEntry(false)
        sync(null)
      }
      throw err
    }
  }
  const dialog = $('dialog')
  const action = (label, fn, cls = '') => {
    const b = button(
      null,
      label,
      async () => {
        if (b.disabled) return
        b.disabled = true
        $('#error').textContent = ''
        try {
          await fn()
        } catch (e) {
          if (dialog.open) $('#error').textContent = e.message
        } finally {
          b.disabled = false
        }
      },
      cls,
    )
    b.textContent = label
    return b
  }
  function render(data, tab = 'friends') {
    modal(data.user ? 'Friends & account' : 'Sign in to CollabCode', '<div id="directory"></div>')
    const body = $('#directory')
    const show = (...items) => body.append(...items)
    const change = async (op, values) => {
      const response = await call(op, values)
      if (body.isConnected && dialog.open) render(response, tab)
    }
    const providerName = (p) => (p === 'github' ? 'GitHub' : 'Google')
    async function login(provider) {
      const { url } = await call('start', {
        provider,
        link: !!data.user,
        remember: !!$('#rememberDevice')?.checked,
      })
      if (!body.isConnected || !dialog.open) {
        await call('cancel')
        return
      }
      body.replaceChildren(
        el(
          'p',
          '',
          'Finish signing in with ' +
            providerName(provider) +
            ' in your browser. Then return here.',
        ),
      )
      if (url) {
        const a = el('a', 'signInLink', 'Open ' + providerName(provider) + ' sign-in')
        a.href = url
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        show(a)
      }
      $('#actions').replaceChildren(action('Cancel sign-in', () => change('cancel')))
      const wait = async () => {
        if (!dialog.open || !body.isConnected) return
        try {
          if ((await call('poll')).waiting) setTimeout(wait, 900)
          else await change('me')
        } catch (e) {
          if (body.isConnected) $('#error').textContent = e.message
        }
      }
      dialog.addEventListener(
        'close',
        () => {
          if (body.isConnected) call('cancel').catch(() => {})
        },
        { once: true },
      )
      setTimeout(wait, 900)
    }
    if (!data.user) {
      if (data.restoreError) {
        show(el('p', '', 'Unable to check your saved session. You can keep working locally.'))
        show(el('p', '', data.restoreError))
        $('#actions').append(
          action('Sign out here', () => change('logout'), 'danger'),
          action('Use locally', () => dialog.close()),
          action('Retry', () => change('me'), 'primary'),
        )
        return
      }
      const providers = ['google', 'github']
      // Local-only launches need no network. Check the live service when
      // someone actually chooses a provider from the welcome screen.
      const welcome = data.available === undefined && data.configured && !data.offline
      const available = welcome ? providers : data.available || []
      const panel = el('div', 'signInPanel')
      if (welcome) panel.id = 'accountWelcome'
      const logo = el('img')
      logo.src = '/collabcode.png'
      logo.alt = ''
      panel.append(logo)
      show(panel)
      const note = !data.configured
        ? 'Account sign-in is disabled on this computer.'
        : data.offline
          ? 'The account service is unreachable. Check your connection or keep working locally.'
          : !available.length
            ? 'The account service is online. Waiting for Google or GitHub registration.'
            : 'Connect with friends and access your saved project links on this computer.'
      panel.append(el('p', '', note))
      const remember = el('input')
      remember.id = 'rememberDevice'
      remember.type = 'checkbox'
      remember.checked = true
      let checking = false
      for (const p of providers) {
        const b = action(
          'Continue with ' + providerName(p),
          async () => {
            if (checking) return
            checking = true
            try {
              if (welcome) {
                const state = await call('me')
                if (!body.isConnected || !dialog.open) return
                if (state.user || !state.available?.includes(p)) return render(state)
              }
              await login(p)
            } finally {
              checking = false
            }
          },
          'loginButton',
        )
        b.disabled = !available.includes(p)
        if (b.disabled) b.title = providerName(p) + ' sign-in is unavailable.'
        panel.append(b)
      }
      if (available.length) {
        const label = el('label', 'rememberDevice')
        label.append(remember, 'Remember me on this computer')
        panel.append(label)
      }
      if (available.length < 2) $('#actions').append(action('Refresh', () => change('me')))
      $('#actions').append(action('Use locally', () => dialog.close()))
      return
    }
    const { user, friends, projects, shares, providers } = data
    const tabs = el('div', 'directoryTabs')
    for (const key of ['friends', 'projects', 'account']) {
      const label = key[0].toUpperCase() + key.slice(1)
      tabs.append(action(label, () => render(data, key), tab === key ? 'active' : ''))
    }
    show(tabs)
    function row(title, note, ...buttons) {
      const row = el('div', 'directoryRow'),
        info = el('div')
      info.append(el('strong', '', title), el('small', '', note))
      row.append(info, ...buttons)
      show(row)
    }
    if (tab === 'account') {
      row(user.name, 'Signed in with ' + providers.map(providerName).join(' and '))
      for (const p of ['github', 'google'])
        if (!providers.includes(p))
          show(action('Link ' + providerName(p), () => login(p), 'loginButton'))
      if (providers.length < 2)
        show(
          el(
            'p',
            '',
            'Link another provider within ten minutes of a fresh sign-in. If needed, sign out and sign back in first.',
          ),
        )
      const devices = data.devices || []
      if (!devices.some((d) => d.current))
        show(el('p', '', 'This session ends when you quit the local service or after 24 hours.'))
      if (devices.length) {
        show(el('strong', '', 'Remembered devices'))
        for (const d of devices) {
          row(
            d.platform + (d.current ? ' · This computer' : '') + ' · ' + d.id.slice(0, 5),
            'Last renewed ' + new Date(d.lastUsed).toLocaleString(),
            ...(d.current
              ? []
              : [action('Sign out device', () => change('revokeDevice', { device: d.id }))]),
          )
        }
        show(el('p', '', 'Remembered sign-ins expire after 30 days of inactivity.'))
      }
      show(action('Sign out on all devices', () => change('logoutAll'), 'danger'))
      $('#actions').append(action('Sign out', () => change('logout')))
    } else if (tab === 'friends') {
      row(
        user.name,
        user.id,
        action('Copy friend code', async () => {
          await navigator.clipboard.writeText(user.id)
          toast('Friend code copied.')
        }),
      )
      const panel = el('div', 'pathrow'),
        field = el('input')
      field.placeholder = 'Paste a friend code'
      field.setAttribute('aria-label', 'Friend code')
      field.maxLength = 16
      panel.append(
        field,
        action('Add friend', () => change('request', { peer: field.value.trim() }), 'primary'),
      )
      show(panel)
      if (!friends.length)
        show(
          el(
            'p',
            '',
            'Share your code privately with a teammate. Adding a friend does not grant project access.',
          ),
        )
      for (const f of friends) {
        const incoming = f.sender !== user.id
        const peer = { peer: f.id }
        const buttons = []
        if (f.accepted)
          buttons.push(action(unread(f) ? 'New message' : 'Message', () => message(f)))
        if (!f.accepted && incoming)
          buttons.push(action('Accept', () => change('accept', peer), 'primary'))
        buttons.push(
          action(f.accepted ? 'Remove' : incoming ? 'Decline' : 'Cancel', () => {
            if (!f.accepted) return change('remove', peer)
            modal('Remove friend?', '<p id="removeFriend"></p>', 'Remove', async () => {
              await call('remove', peer)
              toast('Removed friend and shared links. Existing workspace access is unchanged.')
            })
            $('#removeFriend').textContent =
              'Remove ' +
              f.name +
              ' and delete this conversation and shared links for both of you? Manage workspace invitations separately.'
          }),
        )
        row(
          f.name,
          (f.accepted ? 'Friend' : incoming ? 'Friend request' : 'Request sent') + ' · ' + f.id,
          ...buttons,
        )
      }
    } else {
      const current = project()
      if (current.repo?.startsWith('https://github.com/')) {
        row(
          current.name,
          current.repo,
          action('Save link', () => change('save', current), 'primary'),
        )
      } else show(el('p', '', 'Link a GitHub repository under Project to save it here.'))
      show(
        el(
          'p',
          '',
          'Share only the project name and repository link. GitHub access and live workspace invitations are separate.',
        ),
      )
      for (const item of projects) {
        const { owner, repo, name } = item
        const buttons = [
          action('Clone', () => {
            if (!canSwitch()) return
            modal(
              'Clone project',
              '<p id="cloneTarget"></p>' +
                folderField
                  .replace('Project folder on this computer', 'Parent folder for new checkout')
                  .replace('Use a new local folder', 'Choose an existing folder') +
                '<p>Uses Git on this computer. Creates a new local project with the pushed code. Use an invitation for shared plan, notes and boards.</p>',
              'Clone project',
              async (path) => {
                if (!path) throw Error('Select a parent folder.')
                const result = await api('checkout', { owner, repo, path })
                await open(result.id)
              },
            )
            $('#cloneTarget').textContent = repo
            browse()
          }),
        ]
        if (owner === user.id) {
          buttons.push(
            action('Manage', () => {
              modal(
                'Share project link',
                '<p id="repoToShare"></p><div id="linkAccess"></div><p>People you share with can see this link on all their signed-in devices. This does not grant GitHub or live editing access.</p>',
              )
              $('#repoToShare').textContent = repo
              const list = $('#linkAccess')
              for (const f of friends.filter((f) => f.accepted)) {
                const shared = shares.some((s) => s.recipient === f.id && s.repo === repo)
                const b = action(
                  (shared ? 'Stop sharing with ' : 'Share link with ') + f.name,
                  async () => {
                    const result = await call(shared ? 'unshare' : 'share', { peer: f.id, repo })
                    if (list.isConnected && dialog.open) render(result, tab)
                  },
                  'loginButton',
                )
                b.title = f.id
                list.append(b)
              }
              if (!list.childElementCount) list.append('Add a friend to share a link.')
              $('#actions').append(
                action(
                  'Forget link',
                  async () => render(await call('forget', { repo }), tab),
                  'danger',
                ),
                action('Back', () => render(data, tab)),
              )
            }),
          )
        }
        row(name, (owner === user.id ? 'Saved' : item.author) + ' · ' + repo, ...buttons)
      }
    }
    $('#actions').prepend(action('Refresh', () => change('me')))
    icons()
  }
  async function showDirectory(tab) {
    modal('Friends & account', '<p id="loadingFriends">Checking account…</p>')
    const loading = $('#loadingFriends')
    try {
      const data = await call('me')
      if (loading.isConnected && dialog.open) render(data, tab)
    } catch (e) {
      if (loading.isConnected) loading.textContent = e.message
    }
  }
  $('#friends').onclick = () => showDirectory('friends')
  entry.onclick = () => showDirectory('account')
  function memberActions(row, code, name) {
    const friend = contacts.find((f) => f.id === code)
    if (friend?.accepted) {
      const b = button('MessagesSquare', 'Message ' + friend.name, () => message(friend))
      b.classList.toggle('unread', unread(friend))
      row.append(b)
      return
    }
    const label = friend
      ? friend.sender === me
        ? 'Request sent to '
        : 'Accept request from '
      : 'Add friend '
    row.append(
      button('UserPlus', label + name, () => {
        if (!me || !code || friend) return showDirectory('friends')
        modal(
          'Add friend',
          '<p>Check the friend code with your teammate before sending. Project names are self-reported.</p><strong id="friendTarget"></strong>',
          'Send request',
          async () => {
            await call('request', { peer: code })
            toast('Friend request sent')
          },
        )
        $('#friendTarget').textContent = name + ' · ' + code
      }),
    )
  }
  return {
    actions: memberActions,
    code: () => me,
    async start(status) {
      if (!status?.configured) return
      entry.hidden = false
      if (status.restoring) {
        entry.textContent = 'Checking…'
        try {
          status = await call('restore')
          if (status.restoreError) return
        } catch {
          updateEntry(false)
          return
        }
      } else updateEntry(status.signedIn)
      const check = () => call('me').catch(() => {})
      if (status.signedIn) check()
      setInterval(() => {
        if (!document.hidden && entry.classList.contains('signedIn') && !dialog.open) check()
      }, 30000)
      if (status.signedIn || sessionStorage.ccWelcomeShown || dialog.open) return
      sessionStorage.ccWelcomeShown = '1'
      render(status)
    },
  }
}
