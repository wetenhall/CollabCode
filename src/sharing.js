import { $, button, el, icons, toast } from './ui.js'

export const colors = [
  '#bcaaff',
  '#84e5b9',
  '#ffae92',
  '#8bcfff',
  '#ffd47d',
  '#ff9cc3',
  '#89e7e8',
  '#d8e985',
  '#e9adff',
  '#b8c9ff',
]
for (let i = 0; i < 23; i++)
  colors.push(
    '#' + [0, 8, 4].map((n) => Math.round(186 + 54 * Math.cos(i * 2.4 + n)).toString(16)).join(''),
  )

export function sharing({ api, modal, relay, active }) {
  const actions = $('#actions'),
    dialog = $('dialog')
  function error(err) {
    $('#error').textContent = err.message
  }
  function stop() {
    const b = button(
      null,
      'Stop sharing',
      async () => {
        try {
          await api('stop')
          dialog.close()
          toast('Access removed for everyone. Local copies remain.')
        } catch (err) {
          error(err)
        }
      },
      'danger',
    )
    b.textContent = 'Stop sharing'
    actions.prepend(b)
  }
  function manage() {
    modal(
      'Project access',
      '<div id="members"></div><p>Removing access stops future sync. People keep their local copies.</p>',
    )
    const list = $('#members')
    const add = button('UserPlus', 'Invite another person', () => create())
    add.classList.add('primary')
    add.append('Invite another')
    actions.append(add)
    stop()
    let last = ''
    async function refresh() {
      if (!dialog.open || !list.isConnected) return
      try {
        const data = await api('members')
        if (!list.isConnected) return
        if (JSON.stringify(data) !== last) {
          last = JSON.stringify(data)
          list.replaceChildren()
          if (data.legacy)
            list.append(
              el('p', '', 'An older group code is active. Stop sharing to revoke it for everyone.'),
            )
          for (const m of data.members) {
            const row = el('div', 'accessRow')
            const dot = el('span', 'accessDot')
            dot.style.background = colors[m.color]
            const info = el('div', 'accessInfo')
            const title = m.name || 'Invite ' + m.color
            const status = m.expires
              ? 'Expires ' +
                new Date(m.expires).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })
              : m.online
                ? 'Online'
                : 'Offline'
            info.append(
              el('strong', '', title),
              el(
                'small',
                '',
                m.role + ' · ' + (m.internet ? 'Internet' : 'Direct') + ' · ' + status,
              ),
            )
            const revoke = button(null, 'Remove ' + title, async () => {
              try {
                await api('revoke', { channel: m.channel })
                row.remove()
              } catch (err) {
                error(err)
              }
            })
            revoke.textContent = m.expires ? 'Revoke' : 'Remove'
            row.append(dot, info, revoke)
            list.append(row)
          }
          if (!data.members.length && !data.legacy)
            list.append(el('p', '', 'Only you have access.'))
        }
      } catch (err) {
        error(err)
      }
      setTimeout(refresh, 1300)
    }
    refresh()
    icons()
  }
  function create() {
    modal(
      'Invite a teammate',
      '<p>Share the project plan and Shared space. Your local files and terminal stay private. Codex chats are private unless you share them.</p>' +
        '<label>Access<select id="permission"><option value="editor">Editor · can make changes</option><option value="viewer">Viewer · read only</option></select></label>' +
        (relay
          ? '<details class="connection"><summary>Connection options <span>Encrypted Internet</span></summary><label>Connection<select id="route"><option value="internet">Internet · encrypted</option><option value="direct">Direct · LAN or VPN</option></select></label></details>'
          : '<p>This computer can host on a LAN or private VPN. You can join an internet project with a link.</p>') +
        '<p>Each invite works on one device and expires after 24 hours if unused. Keep this app open for live sync.</p>',
      relay ? 'Create invite' : 'Start sharing',
      async () => {
        const internet = $('#route')?.value === 'internet'
        const role = $('#permission').value
        const data = await api('share', { internet, role })
        setTimeout(() => invite(data, internet, role), 0)
      },
    )
    const route = $('#route')
    if (route)
      route.onchange = () => {
        $('.connection summary span').textContent =
          route.value === 'internet' ? 'Encrypted Internet' : 'Direct · LAN or VPN'
      }
  }
  function invite({ invites, channel }, internet, role) {
    modal(
      'Invite a teammate',
      '<p id="advice" role="status"></p>' +
        (internet ? '' : '<label>Host address<select id="address"></select></label>') +
        '<textarea readonly rows="3" aria-label="Private invite" spellcheck="false"></textarea><p>Send privately to one ' +
        role +
        '. They can paste it in Join project. This invitation expires in 24 hours unless claimed.</p>',
    )
    const area = $('#fields textarea'),
      advice = $('#advice')
    const copy = button(
      'Copy',
      'Copy invite',
      async () => {
        try {
          await navigator.clipboard.writeText(area.value)
          copy.textContent = 'Copied'
        } catch {
          area.select()
          advice.textContent = 'Copy the selected invitation to your clipboard.'
        }
      },
      'primary',
    )
    copy.append('Copy invite')
    const access = button(null, 'Manage access', manage)
    access.textContent = 'Access'
    actions.append(access, copy)
    if (internet) {
      copy.disabled = true
      advice.textContent = 'Connecting to the relay…'
      const start = Date.now()
      async function check() {
        if (!dialog.open || !area.isConnected) return
        try {
          const { members } = await api('members')
          const m = members.find((x) => x.channel === channel)
          if (!m || !m.expires) {
            area.value = ''
            copy.disabled = true
            advice.textContent = m ? 'Invitation accepted.' : 'This invitation is no longer active.'
            return
          }
          copy.disabled = !m.ready
          area.value = m.ready ? invites[0].code : ''
          advice.textContent = m.ready
            ? 'Internet link ready. No VPN required.'
            : Date.now() - start > 7500
              ? 'Relay unavailable. Check your internet connection. Retrying…'
              : 'Connecting to the relay…'
          setTimeout(check, m.ready ? 1800 : 700)
        } catch (err) {
          error(err)
        }
      }
      check()
    } else {
      const select = $('#address')
      for (const { ip, network } of invites)
        select.add(
          new Option(ip + ' · ' + (ip === '127.0.0.1' ? 'This computer only' : network), ip),
        )
      const vpn = invites.find((o) => /^100\./.test(o.ip) || /tailscale|wireguard/i.test(o.network))
      if (vpn) select.value = vpn.ip
      select.onchange = () => {
        area.value = invites[select.selectedIndex].code
        advice.textContent =
          select.value === '127.0.0.1'
            ? 'Same computer only.'
            : 'Use your LAN or private VPN address. Never forward ports to the internet.'
      }
      select.onchange()
    }
    icons()
  }
  if (active) manage()
  else create()
}
