const res={h:{},setHeader(){},status(c){this.c=c;return this},json(b){this.b=b;return this}};
require('./api/caltopo.js')({query:{id:'781SBPG'}},res).then(()=>{console.log(res.c,JSON.stringify(res.b));process.exit(res.c===200&&res.b.points.length===2?0:1)});
