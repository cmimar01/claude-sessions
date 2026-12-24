// Something that is wrong with a plugin. The message is for the user.
const pluginError = (message) => Object.assign(new Error(message), { code: 'plugin' });

module.exports = { pluginError };
