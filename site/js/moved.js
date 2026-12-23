// Forwards an old score address to its replacement, keeping embed mode (?embed=1) and #quiz.
// The page sets data-to; data-quiz="no" drops #quiz where the new page has no test.
(function () {
  var me = document.currentScript;
  var q = /[?&]embed=1(&|$)/.test(location.search) ? '?embed=1' : '';
  var h = me.getAttribute('data-quiz') !== 'no' && /^#quiz(&|$)/.test(location.hash) ? '#quiz' : '';
  location.replace(me.getAttribute('data-to') + q + h);
})();
