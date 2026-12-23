const childProcess = require('child_process');
const { describeError } = require('./log');
const { powershellCommand } = require('./powershell');
const { truncate } = require('./text');

const maxTextLength = 300;
// Windows drops toasts of an app it does not know. The backend has no entry in the start menu, PowerShell has one.
const toastScript = `
$ErrorActionPreference = 'Stop'
$manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$xml = $manager::GetTemplateContent('ToastText02')
$texts = $xml.GetElementsByTagName('text')
[void]$texts.Item(0).AppendChild($xml.CreateTextNode($env:CLAUDE_SESSIONS_TOAST_TITLE))
[void]$texts.Item(1).AppendChild($xml.CreateTextNode($env:CLAUDE_SESSIONS_TOAST_BODY))
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
$manager::CreateToastNotifier($appId).Show($toast)
`;

function createNotify({ platform = process.platform, spawn = childProcess.spawn, log }) {
  const logFailure = (reason) => log(`Benachrichtigung fehlgeschlagen: ${reason}`);

  return function notify({ title, body }) {
    const [shownTitle, shownBody] = [title, body].map((text) => truncate(text, maxTextLength));
    const [file, args] =
      platform === 'win32'
        ? powershellCommand(toastScript)
        : ['notify-send', ['--app-name', 'Claude Sessions', '--', shownTitle, shownBody]];
    const env = { ...process.env, CLAUDE_SESSIONS_TOAST_TITLE: shownTitle, CLAUDE_SESSIONS_TOAST_BODY: shownBody };
    try {
      const child = spawn(file, args, { env, stdio: 'ignore', windowsHide: true });
      child.on('error', (error) => logFailure(describeError(error)));
      child.on('exit', (code) => {
        if (code) logFailure(`Exit-Code ${code}`);
      });
    } catch (error) {
      logFailure(describeError(error));
    }
  };
}

module.exports = { createNotify };
