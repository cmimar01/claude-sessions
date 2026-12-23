const truncate = (text, length) => (text.length > length ? `${text.slice(0, length).trimEnd()}…` : text);

module.exports = { truncate };
