const { app, BrowserWindow } = require('electron');
console.log('Starting overlay window...');
let mainWindow;

app.on('ready', () => {
  mainWindow = new BrowserWindow({
    width: 800,
    height: 480,
    frame: false, // No window frame
    transparent: true, // Transparent background
    alwaysOnTop: true, // Keep the window on top
    // autoHideCursor: true,
    // ignoreMouseEvents: true,
    webPreferences: {
      nodeIntegration: true, // Allow Node.js integration
    },
  });
  mainWindow.loadFile('overlay.html'); // Load the HTML file
});
