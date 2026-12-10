// hls.js ships its light build without its own type entry; it has the same API.
declare module 'hls.js/light' {
  import Hls from 'hls.js';
  export default Hls;
}
