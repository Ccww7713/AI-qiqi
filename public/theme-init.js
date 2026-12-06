(function () {
  try {
    var theme = localStorage.getItem('qiqi.theme') || 'auto'
    var hour = new Date().getHours()
    var night = theme === 'night' || (theme === 'auto' && (hour >= 19 || hour < 7))
    document.documentElement.dataset.theme = night ? 'night' : 'day'
  } catch (error) {
    document.documentElement.dataset.theme = 'day'
  }
})()
