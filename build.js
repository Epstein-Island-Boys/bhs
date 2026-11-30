// Usage: node build.js   -> reads src/game.html (your real game), writes public/index.html (generic article shell + encoded game).
// Edit the game in src/game.html, then re-run this. public/index.html is what gets served.
const fs = require('fs'), zlib = require('zlib');
const src = fs.readFileSync(__dirname + '/src/game.html', 'utf8');
const b64 = zlib.gzipSync(Buffer.from(src, 'utf8'), { level: 9 }).toString('base64');
const shell = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>How Compound Interest Works: A Plain-English Guide</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="A short guide to compound interest, with a simple calculator.">
<meta name="robots" content="noai, noimageai">
<style>body{font:18px/1.6 Georgia,serif;max-width:680px;margin:40px auto;padding:0 18px;color:#222;background:#fff}h1{font-size:1.9em;line-height:1.2}h2{margin-top:1.6em}input{font:inherit;width:7em;margin:0 .6em .6em 0;padding:4px}button{font:inherit;padding:4px 14px}#o{font-weight:bold;margin-top:.6em}</style>
</head>
<body>
<article>
<h1>How Compound Interest Works: A Plain-English Guide</h1>
<p><em>Personal finance basics &middot; 4 min read</em></p>
<p>Compound interest is interest earned on both your original deposit and on the interest that deposit has already earned. Over short periods it looks modest. Over decades it is the main reason that steady saving adds up.</p>
<h2>The basic formula</h2>
<p>The balance after <em>t</em> years is P &times; (1 + r/n)<sup>nt</sup>, where P is the starting amount, r is the annual rate written as a decimal, and n is how many times per year interest is added.</p>
<h2>Why starting early matters</h2>
<p>Two savers who contribute the same total amount can end up with very different balances if one starts ten years sooner. The earlier money simply has more compounding periods to work with.</p>
<h2>Try it yourself</h2>
<p>Principal ($) <input id="p" type="number" value="1000"> Rate (%) <input id="r" type="number" value="5"> Years <input id="y" type="number" value="10"> <button id="c">Calculate</button></p>
<div id="o"></div>
<h2>Key takeaways</h2>
<p>Save early, be consistent, and watch out for fees, which compound against you in the same way that interest compounds for you.</p>
</article>
<script>document.getElementById("c").onclick=function(){var P=+p.value,R=+r.value/100,Y=+y.value;o.textContent="Balance after "+Y+" years: $"+(P*Math.pow(1+R/12,12*Y)).toFixed(2)}</script>
<script>
(async()=>{try{
const d="${b64}";
const u=Uint8Array.from(atob(d),c=>c.charCodeAt(0));
const t=await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
document.open();document.write(t);document.close();
}catch(e){}})()
</script>
</body>
</html>
`;
fs.writeFileSync(__dirname + '/public/index.html', shell);
console.log('built public/index.html', (shell.length / 1e6).toFixed(2) + ' MB');
