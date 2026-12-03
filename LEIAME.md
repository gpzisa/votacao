# Votação da Galera: como colocar no ar (~10 min, grátis)

## 1. Criar o banco no Firebase
1. Acesse https://console.firebase.google.com e clique em **Criar projeto** (pode desligar o Google Analytics).
2. Menu **Criação > Authentication > Vamos começar**. Na aba **Método de login**, ative **Anônimo** e salve.
   (É isso que dá uma identidade única pra cada aparelho, e é por ela que você libera ou não cada celular.)
3. Menu **Criação > Firestore Database > Criar banco de dados**. Escolha o local **southamerica-east1 (São Paulo)** e o **modo de produção**.
4. Na aba **Regras** do Firestore, apague tudo, cole o conteúdo do arquivo `firestore.rules` e clique em **Publicar**.
5. Engrenagem (Configurações do projeto) > **Seus apps** > ícone **</>** (Web) > dê um nome > **Registrar app**.
   Copie os valores de `firebaseConfig` para o arquivo `config.js` (substituindo os `COLE_AQUI`).

## 2. Publicar o site (Netlify, grátis)
1. Crie uma conta grátis em https://app.netlify.com (sem conta, o site some depois de 1 hora).
2. Vá em **Sites > Add new site > Deploy manually** e arraste a pasta inteira do site.
3. Pronto: vai aparecer um link tipo `https://nome-aleatorio.netlify.app`. Dá pra trocar o nome em **Site configuration > Change site name**.

## 3. Virar o dono (faça logo depois de publicar!)
1. Abra o seu link com **/#admin** no final, ex.: `https://votacao-galera.netlify.app/#admin`
2. Toque em **Sou o dono, configurar agora**. Isso só funciona uma vez: depois, ninguém mais vira dono.

## 4. Usar
- Mande o link (sem o /#admin) pra galera. Cada um digita o telefone, escolhe o nome e fica "Aguardando liberação".
- No painel, aba **Pedidos**, você toca em **Liberar aparelho**. O primeiro aparelho liberado de cada nome **fixa o número**.
  Se alguém tentar entrar com o nome de outro usando outro número, o painel mostra "Telefone diferente" e o botão fica travado (o servidor também recusa).
- **Votações**: crie a votação e escolha as opções (as pessoas da lista ou texto livre). Quem for opção não vota nela.
  Cada pessoa vota uma vez só, mesmo que tenha 2 aparelhos liberados. Você pode encerrar a votação e mostrar o resultado pra galera.
- **Nome da competição**: no painel, aba **Competição**, qualquer admin troca o nome que aparece no topo do site e na aba do navegador (ex.: "Copa da Resenha 2026"). **Voltar ao padrão** volta para "Votação da Galera".
- **Personalizar os cartões**: em cada votação, toque em **Editar nome e cartões**. Dá pra mudar o nome e a descrição da votação e, em cada cartão, o texto, um subtítulo, a cor, um ícone (emoji ou até 2 letras) e uma foto (a foto é reduzida no próprio celular antes de salvar). A prévia à esquerda mostra como fica pra galera.
  Mudar o visual não mexe nos votos: as opções e quem não vota ficam travados pelo servidor depois que a votação é criada.
- **Dar permissão a alguém**: na aba **Aparelhos liberados** toque em **Tornar admin**, ou peça pra pessoa abrir `/#admin`,
  te mandar o código que aparece, e cole na aba **Admins**. Admin libera aparelhos, vê as entradas e cria votações; só o dono dá ou tira permissão.
- **Revogar**: na aba Aparelhos liberados, **Revogar** corta o acesso daquele celular na hora.
- **Pessoa trocou de número**: aba **Telefones** > **Desvincular número** > libere o pedido novo.

## Atualizando uma versão antiga
Se o site já estava no ar, além de subir os arquivos novos no Netlify, **cole de novo o `firestore.rules` na aba Regras do Firestore e publique**. Sem isso, salvar o nome da competição e editar cartões dá "Sem permissão".

## Bom saber
- Se a pessoa limpar os dados do navegador, usar aba anônima ou adicionar o site à tela de início do iPhone, o aparelho conta como novo e precisa ser liberado de novo.
- O `config.js` não tem senha nenhuma: ele é público por natureza no Firebase. A proteção está nas regras (`firestore.rules`), que rodam no servidor.
- Pra mudar a lista de nomes, edite a lista em `firestore.rules` (função `people`) **e** em `app.js` (`PEOPLE`), do mesmo jeito nos dois.
- Se aparecer erro de domínio ao abrir o site, adicione seu endereço do Netlify em Authentication > Configurações > Domínios autorizados.
